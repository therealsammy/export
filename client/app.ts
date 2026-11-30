import { buildXlsx, csvZip, sheetRows } from './copysheet'
import { combinedFile, imagesCsv, indexFile, pageFile, uniquePaths, type LiftedPage } from './exporters'
import type * as Kit from './report-kit'
import { liftReport, PAGE_COLUMNS, pageRows, type ReportRow } from './report'
import { setupThemeToggle } from './theme'
import { buildZip } from './zip'

interface Config { renderAvailable: boolean; maxPages: number; minDelayMs: number }
interface Discovery {
  start: string; host: string; scope: string; source: 'sitemap' | 'crawl'; pages: string[]; totalFound: number
  blockedByRobots: number; sitemaps: string[]; robots: { found: boolean; crawlDelay: number | null }; startAllowed: boolean
}
type PageResponse =
  | (LiftedPage & { status: 'ok'; links: string[]; jsHeavy: boolean; renderNote: string | null; noindex: boolean; region: string })
  | { status: 'skipped' | 'failed'; url: string; reason: string }
type Row = ReportRow & { el: HTMLButtonElement; pick: HTMLInputElement }
type Format = 'xlsx' | 'sheet-csv' | 'md-zip' | 'md-one' | 'pdf' | 'csv'

const $ = <T extends Element>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel)!
const form = $<HTMLFormElement>('#lift-form')
const urlInput = $<HTMLInputElement>('#url')
const formError = $<HTMLParagraphElement>('[data-form-error]')
const goBtn = $<HTMLButtonElement>('[data-go]')
const run = $<HTMLElement>('[data-run]')
const how = $<HTMLElement>('[data-how]')
const list = $<HTMLUListElement>('[data-list]')
const preview = $<HTMLElement>('[data-preview]')
const progress = $<HTMLSpanElement>('[data-progress]')
const stopBtn = $<HTMLButtonElement>('[data-stop]')
const downloadBtn = $<HTMLButtonElement>('[data-download]')
const copyBtn = $<HTMLButtonElement>('[data-copy-all]')
const selectAll = $<HTMLInputElement>('[data-select-all]')
const FORMAT_KEY = 'lift-format'
const EXT: Record<Format, string> = { xlsx: '.xlsx', 'sheet-csv': '.csv', 'md-zip': '.zip', 'md-one': '.md', pdf: '.pdf', csv: '.csv' }

let config: Config = { renderAvailable: false, maxPages: 200, minDelayMs: 1000 }
let rows: Row[] = []
let host = ''
let controller: AbortController | null = null
let selected: string | null = null
let view: 'sheet' | 'markdown' = 'sheet'

const nf = new Intl.NumberFormat('en')
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
  })

class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfter: number) { super(message) }
}

async function api<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) })
  const data = (await res.json().catch(() => ({ error: 'The server sent back something odd.' }))) as T & { error?: string }
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status}).`, res.status, Number(res.headers.get('retry-after') ?? '5'))
  return data
}

function toast(message: string): void {
  let el = document.querySelector<HTMLDivElement>('.toast')
  if (!el) {
    el = document.createElement('div')
    el.className = 'toast'
    el.setAttribute('role', 'status')
    document.body.append(el)
  }
  el.textContent = message
  el.classList.add('is-on')
  setTimeout(() => el!.classList.remove('is-on'), 2200)
}

function setStatus(title: string, status: string): void {
  $('[data-run-title]').textContent = title
  $('[data-run-status]').textContent = status
}

function lifted(): (LiftedPage & { jsHeavy: boolean; renderNote: string | null })[] {
  return rows.flatMap((r) => (r.page ? [r.page] : []))
}

/** The lifted pages that are ticked in the list: what every download uses. */
function picked(): (LiftedPage & { jsHeavy: boolean; renderNote: string | null })[] {
  return rows.flatMap((r) => (r.page && r.pick.checked ? [r.page] : []))
}

function format(): Format {
  return (document.querySelector<HTMLInputElement>('input[name="format"]:checked')?.value ?? 'xlsx') as Format
}

function updateStats(planned: number): void {
  const pages = lifted()
  const done = rows.filter((r) => r.status === 'ok' || r.status === 'skipped' || r.status === 'failed').length
  $('[data-stat="pages"]').textContent = nf.format(pages.length)
  $('[data-stat="words"]').textContent = nf.format(pages.reduce((n, p) => n + p.wordCount, 0))
  $('[data-stat="skipped"]').textContent = nf.format(rows.filter((r) => r.status === 'skipped' || r.status === 'failed').length)
  $('[data-stat="alts"]').textContent = nf.format(pages.reduce((n, p) => n + p.images.filter((i) => !i.alt).length, 0))
  progress.style.width = `${planned ? Math.min(100, (done / planned) * 100) : 0}%`
  updateSelection()
}

function updateSelection(): void {
  const ready = rows.filter((r) => r.page)
  const chosen = picked()
  const fmt = format()
  // The report formats cover the whole run, skipped pages included, so they ignore the ticks.
  const whole = fmt === 'pdf' || fmt === 'csv'
  downloadBtn.disabled = whole ? ready.length === 0 : chosen.length === 0
  copyBtn.disabled = chosen.length === 0
  selectAll.disabled = ready.length === 0
  selectAll.checked = ready.length > 0 && chosen.length === ready.length
  selectAll.indeterminate = chosen.length > 0 && chosen.length < ready.length
  $('[data-selected-count]').textContent = ready.length ? `${nf.format(chosen.length)} of ${nf.format(ready.length)} ticked` : ''
  $('[data-download-ext]').textContent = EXT[fmt]
  const count = $('[data-export-count]')
  if (!ready.length) count.textContent = 'Nothing lifted yet.'
  else if (whole) count.textContent = `Covers the whole run: ${nf.format(rows.filter((r) => r.status !== 'queued' && r.status !== 'working').length)} pages, skipped ones included.`
  else if (!chosen.length) count.textContent = 'Tick at least one page in the list below.'
  else {
    const n = chosen.length
    const each = fmt === 'xlsx' ? `${n} tab${n === 1 ? '' : 's'}, one per page` : fmt === 'sheet-csv' ? `${n} CSV${n === 1 ? '' : 's'}, one per page` : fmt === 'md-zip' ? `${n} Markdown file${n === 1 ? '' : 's'}` : `${n} page${n === 1 ? '' : 's'} in one file`
    count.textContent = fmt === 'xlsx' || fmt === 'sheet-csv'
      ? `${each}, ${nf.format(chosen.reduce((t, p) => t + sheetRows(p).length, 0))} rows of copy.`
      : `${each}, ${nf.format(chosen.reduce((t, p) => t + p.wordCount, 0))} words.`
  }
}

function pathOf(url: string): string {
  const u = new URL(url)
  return decodeURIComponent(u.pathname + u.search)
}

function addRow(url: string): Row {
  const li = document.createElement('li')
  li.className = 'page-item'
  const pick = document.createElement('input')
  pick.type = 'checkbox'
  pick.className = 'page-pick'
  pick.disabled = true
  pick.setAttribute('aria-label', `Include ${pathOf(url)} in downloads`)
  pick.addEventListener('change', updateSelection)
  const el = document.createElement('button')
  el.type = 'button'
  el.className = 'page-row'
  el.dataset.status = 'queued'
  el.innerHTML = '<span class="page-dot" aria-hidden="true"></span><span class="page-text"><span class="page-title"></span><span class="page-path"></span></span><span class="page-words"></span>'
  el.querySelector('.page-path')!.textContent = pathOf(url)
  el.querySelector('.page-title')!.textContent = 'Waiting its turn'
  el.addEventListener('click', () => {
    select(url)
    if (matchMedia('(max-width: 960px)').matches) preview.scrollIntoView({ behavior: 'smooth', block: 'start' })
  })
  li.append(pick, el)
  list.append(li)
  const row: Row = { url, status: 'queued', el, pick }
  rows.push(row)
  return row
}

function paintRow(row: Row): void {
  row.el.dataset.status = row.status
  row.pick.disabled = !row.page
  // New pages arrive ticked; after that the tick is the person's call.
  if (row.page && !row.pick.dataset.ready) {
    row.pick.dataset.ready = 'true'
    row.pick.checked = true
  }
  const title = row.el.querySelector('.page-title')!
  const words = row.el.querySelector('.page-words')!
  if (row.status === 'working') title.textContent = 'Lifting…'
  else if (row.page) {
    title.textContent = row.page.title || 'Untitled page'
    words.textContent = `${nf.format(row.page.wordCount)} w`
  } else if (row.reason) {
    title.textContent = row.reason
    words.textContent = row.status === 'skipped' ? 'skip' : 'fail'
  }
  if (selected === row.url) renderPreview(row)
}

function select(url: string): void {
  selected = url
  for (const r of rows) r.el.setAttribute('aria-current', String(r.url === url))
  const row = rows.find((r) => r.url === url)
  if (row) renderPreview(row)
}

function text(tag: string, className: string, content: string): HTMLElement {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = content
  return el
}

function renderPreview(row: Row): void {
  preview.replaceChildren()
  if (!row.page) {
    const p = text('p', 'preview-empty', '')
    p.append(text('span', 'note', row.status === 'queued' || row.status === 'working' ? 'still in the queue. patience' : row.reason ?? 'nothing here'))
    preview.append(p)
    return
  }
  const page = row.page
  const head = document.createElement('div')
  head.className = 'preview-head'
  const titles = document.createElement('div')
  titles.append(text('h3', 'preview-title', page.title || 'Untitled page'))
  const link = text('a', 'preview-url', page.finalUrl) as HTMLAnchorElement
  link.href = page.finalUrl
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  titles.append(link)
  head.append(titles)

  const meta = document.createElement('dl')
  meta.className = 'meta'
  const missing = page.images.filter((i) => !i.alt).length
  const add = (k: string, v: string, warn = false) => {
    meta.append(text('dt', '', k), text('dd', warn ? 'missing' : '', v))
  }
  add('Meta title', page.title || 'Missing', !page.title)
  add('Description', page.description || 'Missing', !page.description)
  add('Headings', `${page.headings.filter((h) => h.level === 1).length} H1, ${page.headings.length} total`, page.headings.filter((h) => h.level === 1).length !== 1)
  add('Images', page.images.length ? `${page.images.length}, ${missing} without alt text` : 'None', missing > 0)
  if (page.canonical && page.canonical !== page.finalUrl) add('Canonical', page.canonical)

  preview.append(head, meta)
  if (page.rendered) preview.append(text('p', 'note preview-note', 'rendered in a real browser first'))
  if (page.jsHeavy) preview.append(text('p', 'note preview-note', page.renderNote ?? 'this page builds itself with JavaScript, so some words may be missing'))

  const bar = document.createElement('div')
  bar.className = 'view-bar'
  const tabs = document.createElement('div')
  tabs.className = 'view-tabs'
  tabs.setAttribute('role', 'group')
  tabs.setAttribute('aria-label', 'Preview as')
  for (const [key, label] of [['sheet', 'Copy sheet'], ['markdown', 'Markdown']] as const) {
    const b = text('button', 'view-tab', label) as HTMLButtonElement
    b.type = 'button'
    b.setAttribute('aria-pressed', String(view === key))
    b.addEventListener('click', () => {
      view = key
      renderPreview(row)
    })
    tabs.append(b)
  }
  const copy = text('button', 'btn btn-sm', view === 'sheet' ? 'Copy rows' : 'Copy page') as HTMLButtonElement
  copy.type = 'button'
  copy.addEventListener('click', () => (view === 'sheet'
    ? copyText(sheetTsv(page), 'Rows copied. Paste them into any sheet.')
    : copyText(page.markdown, 'Page copied.')))
  bar.append(tabs, copy)
  preview.append(bar, view === 'sheet' ? sheetPreview(page) : text('pre', 'md', page.markdown))
}

function sheetTsv(page: LiftedPage): string {
  const cell = (v: string | number | null) => String(v ?? '').replace(/[\t\n\r]+/g, ' ')
  return [['Section', 'Element', 'Current copy', 'New copy', 'Chars', 'Max chars'], ...sheetRows(page).map((r) => [r.section, r.element, r.current, '', r.chars, r.max])]
    .map((cells) => cells.map(cell).join('\t'))
    .join('\n')
}

function sheetPreview(page: LiftedPage): HTMLElement {
  const wrap = document.createElement('div')
  wrap.className = 'sheet'
  const table = document.createElement('table')
  const head = document.createElement('tr')
  for (const h of ['Section', 'Element', 'Current copy', 'Chars']) head.append(text('th', '', h))
  const thead = document.createElement('thead')
  thead.append(head)
  const tbody = document.createElement('tbody')
  let last = ''
  for (const r of sheetRows(page)) {
    const tr = document.createElement('tr')
    if (r.section !== last) tr.className = 'sheet-break'
    tr.append(text('td', 'sheet-section', r.section === last ? '' : r.section))
    last = r.section
    const el = document.createElement('td')
    el.append(text('span', 'sheet-el', r.element))
    tr.append(el)
    const copy = text('td', r.current ? 'sheet-copy' : 'sheet-copy is-empty', r.current || 'Empty')
    if (r.flags) {
      copy.append(text('span', 'sheet-flag', r.flags))
    }
    tr.append(copy)
    const chars = text('td', 'sheet-num', r.max ? `${r.chars}/${r.max}` : String(r.chars))
    if (r.max && r.chars > r.max) chars.classList.add('is-over')
    tr.append(chars)
    tbody.append(tr)
  }
  table.append(thead, tbody)
  wrap.append(table)
  return wrap
}

async function copyText(content: string, done: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(content)
    toast(done)
  } catch {
    toast('Your browser said no to the clipboard. Try a download instead.')
  }
}

function download(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function stamp(): string {
  return new Date().toISOString()
}

function fileBase(): string {
  return `${host.replace(/^www\./, '').replace(/[^a-z0-9.-]/gi, '-')}-content-${stamp().slice(0, 10)}`
}

function markdownZip(pages: LiftedPage[]): Uint8Array<ArrayBuffer> {
  const at = stamp()
  const paths = uniquePaths(pages.map((p) => p.url))
  const base = fileBase()
  return buildZip([
    { name: `${base}/_index.md`, content: indexFile(host, pages, paths, at) },
    { name: `${base}/_all-pages.md`, content: combinedFile(host, pages, at) },
    { name: `${base}/_images.csv`, content: imagesCsv(pages) },
    ...pages.map((p) => ({ name: `${base}/pages/${paths.get(p.url)}`, content: pageFile(p, at) })),
  ])
}

// The PDF and CSV reports come from the shared report kit, loaded on first use (it carries jsPDF).
const KIT = '/report-kit.js'
let kit: Promise<typeof Kit> | null = null
const loadKit = () => (kit ??= (import(KIT) as Promise<typeof Kit>).catch((e: unknown) => { kit = null; throw e }))

async function downloadAs(fmt: Format): Promise<void> {
  const pages = picked()
  const base = fileBase()
  if (fmt === 'xlsx') download(`${base.replace('-content-', '-copy-')}.xlsx`, buildXlsx(host, pages), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  else if (fmt === 'sheet-csv') download(`${base.replace('-content-', '-copy-')}-csv.zip`, csvZip(base.replace('-content-', '-copy-'), pages), 'application/zip')
  else if (fmt === 'md-zip') download(`${base}.zip`, markdownZip(pages), 'application/zip')
  else if (fmt === 'md-one') download(`${base}.md`, combinedFile(host, pages, stamp()), 'text/markdown;charset=utf-8')
  else {
    const k = await loadKit()
    if (fmt === 'pdf') await k.downloadPdf(liftReport(host, rows, new Date()))
    else k.downloadCsv(`${base}-pages`, k.toCsv(PAGE_COLUMNS, pageRows(rows)))
  }
}

downloadBtn.addEventListener('click', async () => {
  const label = downloadBtn.innerHTML
  downloadBtn.disabled = true
  downloadBtn.textContent = 'Packing it up'
  try {
    await downloadAs(format())
  } catch {
    toast('The download did not work. Refresh the page and try again.')
  } finally {
    downloadBtn.innerHTML = label
    updateSelection()
  }
})
copyBtn.addEventListener('click', () => copyText(combinedFile(host, picked(), stamp()), 'Everything copied. Paste away.'))
stopBtn.addEventListener('click', () => controller?.abort())
selectAll.addEventListener('change', () => {
  for (const r of rows) if (r.page) r.pick.checked = selectAll.checked
  updateSelection()
})
for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="format"]')) {
  radio.addEventListener('change', () => {
    try { localStorage.setItem(FORMAT_KEY, radio.value) } catch { /* private mode */ }
    updateSelection()
  })
}

function options() {
  const data = new FormData(form)
  return {
    cap: Number(data.get('cap') ?? 25),
    wholeSite: data.get('scope') === 'site',
    images: data.get('images') === 'on',
    includeChrome: data.get('chrome') === 'on',
    render: data.get('render') === 'on',
  }
}

function finish(title: string, status: string): void {
  progress.parentElement!.classList.remove('is-busy')
  stopBtn.hidden = true
  goBtn.disabled = false
  setStatus(title, status)
  controller = null
}

async function lift(raw: string): Promise<void> {
  const opts = options()
  controller = new AbortController()
  const { signal } = controller
  rows = []
  selected = null
  list.replaceChildren()
  preview.replaceChildren()
  const empty = text('p', 'preview-empty', '')
  empty.append(text('span', 'note', 'pick a page to peek inside'))
  preview.append(empty)
  run.hidden = false
  how.hidden = true
  stopBtn.hidden = false
  goBtn.disabled = true
  progress.parentElement!.classList.add('is-busy')
  updateStats(0)
  $('[data-run-host]').textContent = raw.replace(/^https?:\/\//, '').replace(/\/$/, '')
  setStatus('Looking around', 'Reading robots.txt and hunting for a sitemap.')
  run.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })

  let found: Discovery
  try {
    found = await api<Discovery>('/api/discover', { url: raw, cap: opts.cap, wholeSite: opts.wholeSite }, signal)
  } catch (e) {
    if (signal.aborted) return finish('Stopped', 'Nothing lifted yet. The button is all yours again.')
    return finish('That did not work', e instanceof Error ? e.message : 'Something went sideways.')
  }
  host = found.host
  $('[data-run-host]').textContent = found.host + (found.scope === '/' ? '' : found.scope)
  if (!found.startAllowed && found.pages.length === 0) {
    return finish('robots.txt says no', `${found.host} asks bots to stay out of this page, and Lift listens.`)
  }

  const delay = Math.min(10_000, Math.max(config.minDelayMs, (found.robots.crawlDelay ?? 0) * 1000))
  const queue = [...found.pages]
  const seen = new Set(queue)
  const cap = opts.cap
  queue.forEach(addRow)
  const intro = found.source === 'sitemap'
    ? `Found ${nf.format(found.totalFound)} page${found.totalFound === 1 ? '' : 's'} in the sitemap${found.totalFound > cap ? `. Lifting the first ${cap}` : ''}.`
    : 'No sitemap, so Lift is following links the old-fashioned way.'
  const robotsNote = found.blockedByRobots ? ` Skipping ${found.blockedByRobots} that robots.txt asks us to leave alone.` : ''
  const delayNote = delay > 1000 ? ` The site asks for ${delay / 1000}s between pages, so this takes a little longer.` : ''
  setStatus('Lifting', intro + robotsNote + delayNote)

  for (let i = 0; i < queue.length && i < cap; i++) {
    if (signal.aborted) break
    const row = rows[i]!
    row.status = 'working'
    paintRow(row)
    let attempt = 0
    for (;;) {
      try {
        const res = await api<PageResponse>('/api/page', {
          url: row.url, start: found.start, scope: found.scope, images: opts.images, includeChrome: opts.includeChrome, render: opts.render,
        }, signal)
        if (res.status === 'ok') {
          row.status = 'ok'
          row.page = res
          if (found.source === 'crawl') {
            for (const link of res.links) {
              if (seen.has(link) || queue.length >= cap) continue
              seen.add(link)
              queue.push(link)
              addRow(link)
            }
          }
        } else {
          row.status = res.status
          row.reason = res.reason
        }
        break
      } catch (e) {
        if (signal.aborted) break
        if (e instanceof ApiError && e.status === 429 && attempt < 2) {
          attempt += 1
          $('[data-run-status]').textContent = `${e.message} Waiting ${e.retryAfter}s.`
          await sleep(e.retryAfter * 1000, signal)
          continue
        }
        row.status = 'failed'
        row.reason = e instanceof Error ? e.message : 'Failed.'
        break
      }
    }
    if (signal.aborted && row.status === 'working') row.status = 'queued'
    paintRow(row)
    updateStats(Math.min(queue.length, cap))
    if (!selected && row.page) select(row.url)
    const pages = lifted().length
    $('[data-run-status]').textContent = `${nf.format(pages)} of ${nf.format(Math.min(queue.length, cap))} lifted. ${row.page ? `Just read ${pathOf(row.url)}.` : ''}`
    if (i + 1 < Math.min(queue.length, cap)) await sleep(delay, signal)
  }

  for (const r of rows) if (r.status === 'queued') { r.reason = 'Not lifted'; paintRow(r) }
  const pages = lifted()
  const words = pages.reduce((n, p) => n + p.wordCount, 0)
  updateStats(Math.min(queue.length, cap))
  progress.style.width = '100%'
  if (signal.aborted) finish('Stopped', `You keep what is already lifted: ${nf.format(pages.length)} pages, ${nf.format(words)} words.`)
  else if (pages.length === 0) finish('Came back empty', 'Lift could not read any pages here. The reasons are in the list.')
  else finish('Done', `${nf.format(pages.length)} page${pages.length === 1 ? '' : 's'}, ${nf.format(words)} words. Your files are ready when you are.`)
}

form.addEventListener('submit', (e) => {
  e.preventDefault()
  const raw = urlInput.value.trim()
  formError.hidden = true
  if (!raw || !/^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(raw)) {
    formError.textContent = 'That does not look like a web address. Try something like example.com.'
    formError.hidden = false
    urlInput.focus()
    return
  }
  if (controller) return
  void lift(raw)
})

urlInput.addEventListener('input', () => {
  const scope = form.querySelector<HTMLSelectElement>('select[name="scope"]')!
  let deep = false
  try {
    const v = urlInput.value.trim()
    deep = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).pathname.length > 1
  } catch { /* still typing */ }
  scope.disabled = !deep
  if (!deep) scope.value = 'site'
  else if (scope.dataset.touched !== 'true') scope.value = 'section'
})
form.querySelector('select[name="scope"]')!.addEventListener('change', (e) => { (e.target as HTMLSelectElement).dataset.touched = 'true' })

async function init(): Promise<void> {
  setupThemeToggle($<HTMLButtonElement>('[data-theme-toggle]'))
  try {
    const saved = localStorage.getItem(FORMAT_KEY)
    const radio = saved ? document.querySelector<HTMLInputElement>(`input[name="format"][value="${CSS.escape(saved)}"]`) : null
    if (radio) radio.checked = true
  } catch { /* private mode */ }
  updateSelection()
  urlInput.dispatchEvent(new Event('input'))
  try {
    const res = await fetch('/api/config')
    if (res.ok) config = (await res.json()) as Config
  } catch { /* defaults are fine */ }
  const render = $<HTMLLabelElement>('[data-render-option]')
  const box = render.querySelector('input')!
  if (!config.renderAvailable) {
    box.disabled = true
    render.title = 'Browser rendering is not switched on for this copy of Lift.'
    render.querySelector<HTMLElement>('[data-render-hint]')!.hidden = false
  }
  const preset = new URLSearchParams(location.search).get('url')
  if (preset) {
    urlInput.value = preset
    urlInput.dispatchEvent(new Event('input'))
  }
}

void init()
