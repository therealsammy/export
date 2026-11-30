/** Lift's run as a report: one finding per page for the PDF, and a full page inventory as CSV. */
import type { Finding, ReportDoc, Status } from './report-kit'
import type { LiftedPage } from './exporters'

export type ReportRow = {
  url: string
  status: 'queued' | 'working' | 'ok' | 'skipped' | 'failed'
  page?: LiftedPage & { jsHeavy: boolean; renderNote: string | null }
  reason?: string
}

const THIN = 100
const RANK: Record<Status, number> = { fail: 0, warn: 1, info: 2, pass: 3 }
const nf = new Intl.NumberFormat('en')

function pageFinding(r: ReportRow): Finding {
  const p = r.page
  if (!p) return { status: r.status === 'failed' ? 'fail' : 'info', item: pathOf(r.url), page: r.url, value: r.status, detail: r.reason ?? 'Not lifted.' }
  const notes: [Status, string][] = []
  const h1 = p.headings.filter((h) => h.level === 1).length
  const missingAlt = p.images.filter((i) => !i.alt).length
  if (p.jsHeavy) notes.push(['warn', p.renderNote ?? 'Most of the words only appear after JavaScript runs.'])
  if (p.wordCount < THIN) notes.push(['warn', `Thin page: under ${THIN} words of content.`])
  if (!p.title) notes.push(['warn', 'No meta title.'])
  if (!p.description) notes.push(['info', 'No meta description.'])
  if (h1 !== 1) notes.push(['info', `${h1} H1 headings. One is the norm.`])
  if (missingAlt) notes.push(['warn', `${missingAlt} of ${p.images.length} images have no alt text.`])
  const status = notes.reduce<Status>((s, [n]) => (RANK[n] < RANK[s] ? n : s), 'pass')
  return {
    status,
    item: p.title || pathOf(p.finalUrl),
    page: p.finalUrl,
    value: `${nf.format(p.wordCount)} words`,
    detail: notes.length ? notes.map(([, t]) => t).join(' ') : 'Lifted cleanly.',
    ...(p.jsHeavy ? { fix: 'Render the main content on the server so crawlers see it.' } : {}),
  }
}

export function liftReport(host: string, rows: ReportRow[], at: Date): ReportDoc {
  const done = rows.filter((r) => r.status === 'ok' || r.status === 'skipped' || r.status === 'failed')
  const pages = done.flatMap((r) => (r.page ? [r.page] : []))
  const words = pages.reduce((n, p) => n + p.wordCount, 0)
  const thin = pages.filter((p) => p.wordCount < THIN).length
  const alts = pages.reduce((n, p) => n + p.images.filter((i) => !i.alt).length, 0)
  const skipped = done.length - pages.length
  return {
    tool: 'Lift',
    code: 'L-03',
    target: host,
    title: pages.length ? `${nf.format(pages.length)} page${pages.length === 1 ? '' : 's'} lifted, ${nf.format(words)} words in all.` : 'No pages lifted.',
    lede: 'Every page Lift read on this site, with the content problems worth a look. The Markdown itself is in the .zip download.',
    createdAt: at,
    stats: [
      { label: 'Pages lifted', value: `${nf.format(pages.length)} of ${nf.format(done.length)}` },
      { label: 'Words', value: nf.format(words) },
      { label: 'Thin pages', value: nf.format(thin), status: thin ? 'warn' : 'pass' },
      { label: 'Images without alt', value: nf.format(alts), status: alts ? 'warn' : 'pass' },
      ...(skipped ? [{ label: 'Skipped or failed', value: nf.format(skipped), status: 'info' as const }] : []),
    ],
    findingsTitle: 'Page by page',
    pageColumn: 'Page',
    findings: done.map(pageFinding),
  }
}

/** Columns for the page inventory CSV. */
export const PAGE_COLUMNS = ['url', 'final_url', 'status', 'title', 'description', 'canonical', 'words', 'h1', 'headings', 'images', 'images_missing_alt', 'rendered', 'js_heavy', 'note']

export function pageRows(rows: ReportRow[]): (string | number)[][] {
  return rows
    .filter((r) => r.status === 'ok' || r.status === 'skipped' || r.status === 'failed')
    .map((r) => {
      const p = r.page
      if (!p) return [r.url, '', r.status, '', '', '', '', '', '', '', '', '', '', r.reason ?? '']
      return [r.url, p.finalUrl, r.status, p.title, p.description, p.canonical ?? '', p.wordCount, p.headings.filter((h) => h.level === 1).length, p.headings.length, p.images.length, p.images.filter((i) => !i.alt).length, p.rendered ? 'yes' : 'no', p.jsHeavy ? 'yes' : 'no', p.renderNote ?? '']
    })
}

function pathOf(url: string): string {
  try {
    const u = new URL(url)
    return decodeURIComponent(u.pathname + u.search)
  } catch {
    return url
  }
}
