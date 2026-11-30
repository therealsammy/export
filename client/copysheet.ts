/**
 * The copy-editing sheet: every piece of copy on a page as a row, with room for
 * the rewrite. Comes out as an Excel workbook (one tab per page) or as CSVs.
 */
import { pagePath } from './exporters'
import { buildZip } from './zip'

export interface CopyRow { section: string; element: string; text: string; link?: string }
export interface SheetPage { url: string; finalUrl: string; title: string; description: string; wordCount: number; copy: CopyRow[] }

export interface SheetRow {
  n: number
  section: string
  element: string
  current: string
  chars: number
  words: number
  /** Suggested maximum length for the new copy, where there is a common norm. */
  max: number | null
  link: string
  flags: string
}

export const STATUSES = ['To do', 'Rewriting', 'Ready for review', 'Approved', 'Keep as is']

/** Column headers, in order. "New copy", "Status" and "Notes" are left for the writer. */
export const COLUMNS = ['#', 'Section', 'Element', 'Current copy', 'New copy', 'Current chars', 'Current words', 'Max chars', 'New chars', 'Fit', 'Status', 'Notes', 'Link or source', 'Lift notes'] as const

// Common length guidance. Search results cut titles near 60 characters and descriptions near 155;
// screen readers handle alts best under about 125; buttons and nav links stay short.
const MAX: Record<string, number> = {
  'Meta title': 60, 'Meta description': 155, H1: 70, H2: 70, H3: 80, Button: 25, Link: 60, 'Image alt': 125, Placeholder: 40, 'Form label': 40,
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}

export function sheetRows(page: SheetPage): SheetRow[] {
  const meta: CopyRow[] = [
    { section: 'Search listing', element: 'Meta title', text: page.title },
    { section: 'Search listing', element: 'Meta description', text: page.description },
  ]
  const h1s = page.copy.filter((r) => r.element === 'H1').length
  const seen = new Map<string, number>()
  for (const r of page.copy) if (r.text) seen.set(r.text, (seen.get(r.text) ?? 0) + 1)

  return [...meta, ...page.copy].map((r, i) => {
    const chars = [...r.text].length
    const max = MAX[r.element] ?? null
    const flags: string[] = []
    if (!r.text) flags.push(r.element === 'Image alt' ? 'Missing alt text.' : `Missing ${r.element.toLowerCase()}.`)
    if (max && chars > max) flags.push(`Over ${max} characters.`)
    if (r.element === 'Meta description' && r.text && chars < 70) flags.push('Short for a description.')
    if (r.element === 'H1' && h1s > 1) flags.push(`One of ${h1s} H1s.`)
    if (r.element !== 'Image alt' && r.text.length > 12 && (seen.get(r.text) ?? 0) > 1) flags.push('Repeated on this page.')
    return {
      n: i + 1,
      section: r.section,
      element: r.element,
      current: r.text,
      chars,
      words: countWords(r.text),
      max,
      link: r.link ?? '',
      flags: flags.join(' '),
    }
  })
}

/* ---------- CSV ---------- */

// A cell that starts with = + - @ would run as a formula in Excel or Sheets, so it is quoted as text.
function csvCell(v: string | number | null): string {
  if (v === null) return ''
  let s = String(v)
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s
}

function csvLine(cells: (string | number | null)[]): string {
  return cells.map(csvCell).join(',')
}

function csvRow(r: SheetRow): (string | number | null)[] {
  return [r.n, r.section, r.element, r.current, '', r.chars, r.words, r.max, '', '', 'To do', '', r.link, r.flags]
}

export function pageCsv(page: SheetPage): string {
  // A byte order mark so Excel opens the file as UTF-8.
  return '﻿' + [csvLine([...COLUMNS]), ...sheetRows(page).map((r) => csvLine(csvRow(r)))].join('\r\n') + '\r\n'
}

export function allPagesCsv(pages: SheetPage[]): string {
  const lines = [csvLine(['Page', 'URL', ...COLUMNS])]
  for (const p of pages) for (const r of sheetRows(p)) lines.push(csvLine([p.title || pathOf(p.finalUrl), p.finalUrl, ...csvRow(r)]))
  return '﻿' + lines.join('\r\n') + '\r\n'
}

export function csvZip(base: string, pages: SheetPage[]): Uint8Array<ArrayBuffer> {
  const names = new Set<string>()
  const entries = pages.map((p) => {
    const stem = pagePath(p.url).replace(/\.md$/, '').replace(/\//g, '__')
    let name = `${stem}.csv`
    for (let i = 2; names.has(name); i++) name = `${stem}-${i}.csv`
    names.add(name)
    return { name: `${base}/${name}`, content: pageCsv(p) }
  })
  return buildZip([{ name: `${base}/_all-pages.csv`, content: allPagesCsv(pages) }, ...entries])
}

/* ---------- Excel ---------- */

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const MAX_CELL = 32_000

// Style ids, matching the cellXfs list in styles().
const S = { body: 0, header: 1, wrap: 2, newCopy: 3, num: 4, muted: 5, link: 6, title: 7, label: 8, intro: 9 } as const

function xml(text: string): string {
  return text
    .slice(0, MAX_CELL)
    .replace(/[^\u0009\u000A\u000D -퟿-�\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function col(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

type Cell = { v: string | number | null; s?: number; f?: string }

function cellXml(ref: string, c: Cell): string {
  const s = c.s ? ` s="${c.s}"` : ''
  if (c.f) return `<c r="${ref}"${s}><f>${xml(c.f)}</f></c>`
  if (c.v === null || c.v === '') return c.s ? `<c r="${ref}"${s}/>` : ''
  if (typeof c.v === 'number') return `<c r="${ref}"${s}><v>${c.v}</v></c>`
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xml(c.v)}</t></is></c>`
}

function rowXml(r: number, cells: Cell[], height?: number): string {
  const ht = height ? ` ht="${height}" customHeight="1"` : ''
  return `<row r="${r}"${ht}>${cells.map((c, i) => cellXml(`${col(i)}${r}`, c)).join('')}</row>`
}

/** Sheet names: 31 characters, none of []:*?/\ and unique within the workbook (case-insensitive). */
export function sheetNames(pages: SheetPage[]): string[] {
  const used = new Set<string>(['overview'])
  return pages.map((p) => {
    const path = pathOf(p.finalUrl).replace(/^\/|\/$/g, '')
    const stem = (path || 'Home').replace(/[[\]:*?/\\]+/g, '-').replace(/^'+|'+$/g, '').slice(0, 28) || 'Page'
    let name = stem
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${stem.slice(0, 28)} ${i}`
    used.add(name.toLowerCase())
    return name
  })
}

const WIDTHS = [5, 22, 17, 60, 60, 9, 9, 9, 9, 13, 16, 30, 36, 28]

function pageSheet(page: SheetPage): string {
  const rows = sheetRows(page)
  const last = rows.length + 1
  const header = rowXml(1, COLUMNS.map((h) => ({ v: h, s: S.header })), 22)
  const body = rows.map((r, i) => {
    const n = i + 2
    return rowXml(n, [
      { v: r.n, s: S.num },
      { v: r.section, s: S.wrap },
      { v: r.element, s: S.label },
      { v: r.current, s: S.wrap },
      { v: null, s: S.newCopy },
      { v: r.chars, s: S.num },
      { v: r.words, s: S.num },
      { v: r.max, s: S.num },
      { v: null, s: S.num, f: `IF(E${n}="","",LEN(E${n}))` },
      { v: null, s: S.body, f: `IF(OR(E${n}="",H${n}=""),"",IF(LEN(E${n})<=H${n},"Fits","Over by "&(LEN(E${n})-H${n})))` },
      { v: 'To do', s: S.body },
      { v: null, s: S.wrap },
      { v: r.link, s: S.muted },
      { v: r.flags, s: S.muted },
    ])
  })
  const cols = WIDTHS.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')
  const lastCol = col(COLUMNS.length - 1)
  return XML_HEAD +
    `<worksheet xmlns="${NS}" xmlns:r="${REL_NS}">` +
    `<sheetPr><tabColor rgb="FF2F55E0"/><pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<sheetViews><sheetView workbookViewId="0" zoomScale="110"><pane xSplit="4" ySplit="1" topLeftCell="E2" activePane="bottomRight" state="frozen"/><selection pane="bottomRight" activeCell="E2" sqref="E2"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="18"/>` +
    `<cols>${cols}</cols>` +
    `<sheetData>${header}${body.join('')}</sheetData>` +
    `<autoFilter ref="A1:${lastCol}${last}"/>` +
    `<conditionalFormatting sqref="J2:J${last}"><cfRule type="beginsWith" dxfId="0" priority="1" operator="beginsWith" text="Over"><formula>LEFT(J2,4)="Over"</formula></cfRule></conditionalFormatting>` +
    `<dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="K2:K${last}"><formula1>"${STATUSES.join(',')}"</formula1></dataValidation></dataValidations>` +
    `<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>` +
    `<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>` +
    `</worksheet>`
}

function overviewSheet(host: string, pages: SheetPage[], names: string[], at: Date): string {
  const total = pages.reduce((n, p) => n + sheetRows(p).length, 0)
  const head = ['Page', 'Tab', 'URL', 'Copy rows', 'Words', 'Meta title', 'Meta description']
  const rows = [
    rowXml(1, [{ v: `${host}: copy sheet`, s: S.title }], 30),
    rowXml(2, [{ v: `${pages.length} page${pages.length === 1 ? '' : 's'}, ${total} rows of copy. Lifted ${at.toISOString().slice(0, 10)}. Write in the yellow New copy column on each tab.`, s: S.intro }]),
    rowXml(4, head.map((h) => ({ v: h, s: S.header })), 22),
    ...pages.map((p, i) => rowXml(i + 5, [
      { v: p.title || pathOf(p.finalUrl), s: S.wrap },
      { v: names[i]!, s: S.link },
      { v: p.finalUrl, s: S.muted },
      { v: sheetRows(p).length, s: S.num },
      { v: p.wordCount, s: S.num },
      { v: p.title, s: S.wrap },
      { v: p.description, s: S.wrap },
    ])),
  ]
  const links = names.map((n, i) => `<hyperlink ref="B${i + 5}" location="'${xml(n.replace(/'/g, "''"))}'!A1" display="${xml(n)}"/>`).join('')
  const widths = [40, 24, 44, 11, 9, 44, 60]
  return XML_HEAD +
    `<worksheet xmlns="${NS}" xmlns:r="${REL_NS}">` +
    `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<sheetViews><sheetView workbookViewId="0" tabSelected="1" showGridLines="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    (pages.length ? `<hyperlinks>${links}</hyperlinks>` : '') +
    `<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>` +
    `<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>` +
    `</worksheet>`
}

function styles(): string {
  const font = (extra = '', color = 'FF1F2328', size = 11) => `<font>${extra}<sz val="${size}"/><color rgb="${color}"/><name val="Arial"/><family val="2"/></font>`
  const fonts = [font(), font('<b/>', 'FFFFFFFF'), font('', 'FF4A505A', 10), font('<u/>', 'FF2648C9'), font('<b/>', 'FF1F2328', 16), font('<b/>')]
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FF2F55E0"/><bgColor indexed="64"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFFF4C7"/><bgColor indexed="64"/></patternFill></fill>',
  ]
  const borders = [
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    '<border><left/><right/><top/><bottom style="thin"><color rgb="FFD9D4C8"/></bottom><diagonal/></border>',
  ]
  const top = '<alignment vertical="top"/>'
  const wrap = '<alignment vertical="top" wrapText="1"/>'
  const xf = (font: number, fill: number, border: number, align: string) =>
    `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`
  const cellXfs = [
    xf(0, 0, 1, top), // body
    xf(1, 2, 0, '<alignment vertical="center" wrapText="1"/>'), // header
    xf(0, 0, 1, wrap), // wrap
    xf(0, 3, 1, wrap), // new copy
    xf(0, 0, 1, '<alignment horizontal="right" vertical="top"/>'), // num
    xf(2, 0, 1, wrap), // muted
    xf(3, 0, 1, top), // link
    xf(4, 0, 0, '<alignment vertical="center"/>'), // title
    xf(5, 0, 1, top), // label
    xf(2, 0, 0, top), // intro
  ]
  return XML_HEAD +
    `<styleSheet xmlns="${NS}">` +
    `<fonts count="${fonts.length}">${fonts.join('')}</fonts>` +
    `<fills count="${fills.length}">${fills.join('')}</fills>` +
    `<borders count="${borders.length}">${borders.join('')}</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="${cellXfs.length}">${cellXfs.join('')}</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `<dxfs count="1"><dxf><font><b/><color rgb="FF2648C9"/></font></dxf></dxfs>` +
    `</styleSheet>`
}

export function buildXlsx(host: string, pages: SheetPage[], at = new Date()): Uint8Array<ArrayBuffer> {
  const names = sheetNames(pages)
  const sheets = ['Overview', ...names]
  const contentTypes = XML_HEAD +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
    '</Types>'
  const rootRels = XML_HEAD +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '</Relationships>'
  const core = XML_HEAD +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dc:title>${xml(host)}: copy sheet</dc:title><dc:creator>Lift</dc:creator>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${at.toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created>` +
    '</cp:coreProperties>'
  const workbook = XML_HEAD +
    `<workbook xmlns="${NS}" xmlns:r="${REL_NS}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>` +
    sheets.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
    '</sheets>' +
    `<definedNames>${names.map((n, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i + 1}" hidden="1">'${xml(n.replace(/'/g, "''"))}'!$A$1:$${col(COLUMNS.length - 1)}$${sheetRows(pages[i]!).length + 1}</definedName>`).join('')}</definedNames>` +
    '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>'
  const workbookRels = XML_HEAD +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
    `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    '</Relationships>'

  return buildZip([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'docProps/core.xml', content: core },
    { name: 'xl/workbook.xml', content: workbook },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRels },
    { name: 'xl/styles.xml', content: styles() },
    { name: 'xl/worksheets/sheet1.xml', content: overviewSheet(host, pages, names, at) },
    ...pages.map((p, i) => ({ name: `xl/worksheets/sheet${i + 2}.xml`, content: pageSheet(p) })),
  ], at)
}

function pathOf(url: string): string {
  try {
    const u = new URL(url)
    return decodeURIComponent(u.pathname + u.search)
  } catch {
    return url
  }
}
