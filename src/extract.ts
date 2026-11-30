/** Pulls the main content of an HTML page out as Markdown, using HTMLRewriter. */
import { decodeEntities } from './entities'
import { CopyCollector, type CopyRow } from './copy'
import { MarkdownBuilder, type ImageRef } from './markdown'

export interface PageContent {
  title: string
  description: string
  canonical: string | null
  lang: string | null
  noindex: boolean
  markdown: string
  /** The same content as rows for a copy-editing sheet. */
  copy: CopyRow[]
  wordCount: number
  headings: { level: number; text: string }[]
  images: ImageRef[]
  links: string[]
  region: Region
  jsHeavy: boolean
}

export interface ExtractOptions {
  /** Keep nav, footer and asides instead of trimming them. */
  includeChrome?: boolean
  /** Write image references into the Markdown (they are always listed separately). */
  images?: boolean
}

type Region = 'main' | 'article' | 'body'

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'param'])
const ALWAYS_SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'select', 'textarea', 'dialog', 'head', 'math'])
const CHROME_TAGS = new Set(['nav', 'footer', 'aside'])
const CHROME_ROLES = new Set(['navigation', 'contentinfo', 'complementary', 'banner', 'search'])
const CHROME_HINT = /(^|[\s_-])(site-header|masthead|navbar|top-?bar|cookie|consent|gdpr|skip-link|breadcrumbs?)([\s_-]|$)/i
const MIN_WORDS = 60

function pickRegion(html: string): Region {
  if (/<main[\s>]/i.test(html) || /role\s*=\s*["']?main["'\s>]/i.test(html)) return 'main'
  const articles = html.match(/<article[\s>]/gi)?.length ?? 0
  return articles === 1 ? 'article' : 'body'
}

export function countWords(markdown: string): number {
  const text = markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`|-]/g, ' ')
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}

function headingsOf(markdown: string): { level: number; text: string }[] {
  const out: { level: number; text: string }[] = []
  let inCode = false
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) inCode = !inCode
    const m = !inCode && /^(#{1,6}) (.+)$/.exec(line)
    if (m) out.push({ level: m[1]!.length, text: m[2]! })
  }
  return out
}

async function run(html: string, base: URL, region: Region, opts: ExtractOptions): Promise<PageContent> {
  const builder = new MarkdownBuilder(base, opts.images ?? true)
  const copy = new CopyCollector(base)
  const links = new Set<string>()
  let title = ''
  let ogTitle = ''
  let description = ''
  let ogDescription = ''
  let canonical: string | null = null
  let lang: string | null = null
  let noindex = false
  let inTitle = false
  let capture = region === 'body' ? 1 : 0
  let captured = false
  let skip = 0
  let pending = ''
  let pageBase = base

  const attr = (el: Element) => (name: string) => {
    const v = el.getAttribute(name)
    return v === null ? null : decodeEntities(v)
  }

  const rewriter = new HTMLRewriter()
    .on('*', {
      element(el) {
        const tag = el.tagName.toLowerCase()
        const get = attr(el)
        if (tag === 'html') lang = get('lang')
        else if (tag === 'base') {
          const href = get('href')
          if (href) try { pageBase = new URL(href, base) } catch { /* ignore a broken base */ }
        } else if (tag === 'title' && !title) {
          inTitle = true
          el.onEndTag(() => { inTitle = false })
          return
        } else if (tag === 'meta') {
          const name = (get('name') ?? get('property') ?? '').toLowerCase()
          const content = get('content') ?? ''
          if (name === 'description') description = content
          else if (name === 'og:description') ogDescription = content
          else if (name === 'og:title') ogTitle = content
          else if (name === 'robots' && /noindex/i.test(content)) noindex = true
          return
        } else if (tag === 'link') {
          if ((get('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical')) {
            const href = get('href')
            if (href) try { canonical = new URL(href, pageBase).toString() } catch { /* ignore */ }
          }
          return
        }
        if (tag === 'a') {
          const href = get('href')
          if (href && !href.startsWith('#')) try { links.add(new URL(href, pageBase).toString()) } catch { /* ignore */ }
        }
        if (skip > 0) return

        if (capture === 0) {
          const starts = region === 'main' ? tag === 'main' || get('role') === 'main' : tag === 'article'
          if (!starts || captured) return
          capture = 1
          captured = true
          el.onEndTag(() => { capture = 0 })
          return
        }

        const role = (get('role') ?? '').toLowerCase()
        const hint = `${get('class') ?? ''} ${get('id') ?? ''}`
        const chrome = !opts.includeChrome && (
          region === 'main'
            ? tag === 'nav' || role === 'navigation'
            : CHROME_TAGS.has(tag) || CHROME_ROLES.has(role) || (tag === 'header' && CHROME_HINT.test(hint)) || (tag === 'div' && /(^|\s)(cookie|consent)/i.test(hint))
        )
        const hidden = el.hasAttribute('hidden') || get('aria-hidden') === 'true' || /display\s*:\s*none/i.test(get('style') ?? '')
        if (ALWAYS_SKIP.has(tag) || chrome || hidden) {
          if (VOID.has(tag)) return
          skip += 1
          try { el.onEndTag(() => { skip -= 1 }) } catch { skip -= 1 }
          return
        }
        builder.open(tag, get)
        copy.start(tag, get)
        if (!VOID.has(tag)) {
          try {
            el.onEndTag(() => {
              builder.close(tag)
              copy.end(tag)
            })
          } catch { /* no end tag */ }
        }
      },
    })
    .onDocument({
      text(t) {
        pending += t.text
        if (!t.lastInTextNode) return
        const text = decodeEntities(pending)
        pending = ''
        if (inTitle) title += text
        else if (capture > 0 && skip === 0) {
          builder.text(text)
          copy.text(text)
        }
      },
    })

  await rewriter.transform(new Response(html, { headers: { 'content-type': 'text/html' } })).arrayBuffer()
  const markdown = builder.finish()
  const wordCount = countWords(markdown)
  return {
    title: (title || ogTitle).replace(/\s+/g, ' ').trim(),
    description: (description || ogDescription).replace(/\s+/g, ' ').trim(),
    canonical,
    lang,
    noindex,
    markdown,
    copy: copy.finish(),
    wordCount,
    headings: headingsOf(markdown),
    images: builder.images,
    links: [...links],
    region,
    jsHeavy: wordCount < MIN_WORDS && /id=["'](root|app|__next|__nuxt|svelte)["']|data-reactroot|ng-version|data-server-rendered/i.test(html),
  }
}

export async function extractPage(html: string, url: URL, opts: ExtractOptions = {}): Promise<PageContent> {
  const region = pickRegion(html)
  const first = await run(html, url, region, opts)
  if (region === 'body' || first.wordCount >= MIN_WORDS) return first
  const wider = await run(html, url, 'body', opts)
  return wider.wordCount > first.wordCount ? wider : first
}
