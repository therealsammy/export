/** Shapes lifted pages into files: one Markdown file per page, an index, and one combined file. */
import type { CopyRow } from './copysheet'

export interface LiftedPage {
  url: string
  finalUrl: string
  title: string
  description: string
  canonical: string | null
  wordCount: number
  headings: { level: number; text: string }[]
  images: { src: string; alt: string }[]
  markdown: string
  copy: CopyRow[]
  rendered: boolean
}

const yaml = (v: string) => JSON.stringify(v)

export function pagePath(url: string): string {
  const u = new URL(url)
  let path = decodeURIComponent(u.pathname).replace(/\/+$/, '')
  if (!path) path = '/index'
  const clean = path
    .split('/')
    .filter(Boolean)
    .map((seg) => seg.replace(/\.(html?|php|aspx?)$/i, '').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'page')
    .join('/')
  const query = u.search ? `-${u.search.slice(1).replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40)}` : ''
  return `${clean}${query}.md`
}

export function uniquePaths(urls: string[]): Map<string, string> {
  const used = new Set<string>()
  const out = new Map<string, string>()
  for (const url of urls) {
    let p = pagePath(url)
    for (let i = 2; used.has(p); i++) p = pagePath(url).replace(/\.md$/, `-${i}.md`)
    used.add(p)
    out.set(url, p)
  }
  return out
}

export function pageFile(page: LiftedPage, exportedAt: string): string {
  const missingAlts = page.images.filter((i) => !i.alt).length
  const front = [
    '---',
    `url: ${yaml(page.finalUrl)}`,
    `title: ${yaml(page.title)}`,
    `description: ${yaml(page.description)}`,
    ...(page.canonical ? [`canonical: ${yaml(page.canonical)}`] : []),
    `word_count: ${page.wordCount}`,
    `images: ${page.images.length}`,
    `images_missing_alt: ${missingAlts}`,
    `lifted_at: ${yaml(exportedAt)}`,
    '---',
    '',
  ]
  return front.join('\n') + page.markdown
}

export function indexFile(host: string, pages: LiftedPage[], paths: Map<string, string>, exportedAt: string): string {
  const rows = pages.map((p) => `| [${(p.title || p.finalUrl).replace(/\|/g, '\\|')}](${paths.get(p.url)}) | ${p.finalUrl} | ${p.wordCount} |`)
  return [
    `# ${host}: content export`,
    '',
    `Lifted ${pages.length} pages on ${exportedAt.slice(0, 10)}. ${pages.reduce((n, p) => n + p.wordCount, 0).toLocaleString('en')} words in total.`,
    '',
    '| Page | URL | Words |',
    '| --- | --- | --- |',
    ...rows,
    '',
  ].join('\n')
}

export function imagesCsv(pages: LiftedPage[]): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`
  const lines = ['page,image,alt']
  for (const p of pages) for (const img of p.images) lines.push([p.finalUrl, img.src, img.alt].map(q).join(','))
  return lines.join('\n') + '\n'
}

function anchor(text: string, n: number): string {
  return `page-${n}-${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40)}`
}

/** Shifts headings down a level so each page sits under its own H2 in the combined file. */
function demote(markdown: string): string {
  let inCode = false
  return markdown
    .split('\n')
    .map((line) => {
      if (line.startsWith('```')) inCode = !inCode
      if (inCode) return line
      return /^#{1,5} /.test(line) ? `##${line}` : /^###### /.test(line) ? `**${line.slice(7)}**` : line
    })
    .join('\n')
}

export function combinedFile(host: string, pages: LiftedPage[], exportedAt: string): string {
  const total = pages.reduce((n, p) => n + p.wordCount, 0)
  const toc = pages.map((p, i) => `${i + 1}. [${(p.title || p.finalUrl).replace(/[[\]]/g, '')}](#${anchor(p.title || 'page', i + 1)})`)
  const body = pages.map((p, i) => {
    const meta = [
      `<a id="${anchor(p.title || 'page', i + 1)}"></a>`,
      `## ${i + 1}. ${p.title || p.finalUrl}`,
      '',
      `**URL:** ${p.finalUrl}  `,
      `**Meta title:** ${p.title || '_none_'}  `,
      `**Meta description:** ${p.description || '_none_'}  `,
      `**Words:** ${p.wordCount}`,
      '',
    ]
    return meta.join('\n') + demote(p.markdown).trim()
  })
  return [
    `# ${host}: content export`,
    '',
    `Lifted ${pages.length} pages on ${exportedAt.slice(0, 10)}. ${total.toLocaleString('en')} words in total.`,
    '',
    '## Contents',
    '',
    ...toc,
    '',
    ...body.flatMap((b) => ['---', '', b, '']),
  ].join('\n')
}
