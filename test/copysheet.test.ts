import { describe, expect, it } from 'vitest'
import { buildXlsx, pageCsv, sheetNames, sheetRows, type SheetPage } from '../client/copysheet'

const page = (path: string, copy: SheetPage['copy'] = []): SheetPage => ({
  url: `https://example.com${path}`, finalUrl: `https://example.com${path}`, title: 'About us', description: '', wordCount: 10, copy,
})

describe('copy sheet', () => {
  it('starts with the search listing and flags what needs attention', () => {
    const rows = sheetRows(page('/about', [
      { section: 'Hi', element: 'H1', text: 'Hi' },
      { section: 'Hi', element: 'H1', text: 'Hello again' },
      { section: 'Hi', element: 'Button', text: 'Click here to start your free trial today' },
      { section: 'Hi', element: 'Image alt', text: '', link: 'https://example.com/a.jpg' },
    ]))
    expect(rows.map((r) => [r.element, r.current, r.max])).toEqual([
      ['Meta title', 'About us', 60], ['Meta description', '', 155], ['H1', 'Hi', 70], ['H1', 'Hello again', 70],
      ['Button', 'Click here to start your free trial today', 25], ['Image alt', '', 125],
    ])
    expect(rows[1]!.flags).toBe('Missing meta description.')
    expect(rows[2]!.flags).toBe('One of 2 H1s.')
    expect(rows[4]!.flags).toBe('Over 25 characters.')
    expect(rows[5]!.flags).toBe('Missing alt text.')
  })

  it('keeps page text from running as a spreadsheet formula in CSV', () => {
    const csv = pageCsv(page('/', [{ section: 'S', element: 'Paragraph', text: '=HYPERLINK("http://x")' }]))
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`)
    expect(csv.startsWith('﻿#,Section,Element,Current copy,New copy')).toBe(true)
  })

  it('names tabs within Excel rules and keeps them unique', () => {
    expect(sheetNames([page('/'), page('/blog/a-very-long-post-title-that-goes-on-and-on'), page('/blog/a-very-long-post-title-that-goes-on-and-on-2'), page('/overview')]))
      .toEqual(['Home', 'blog-a-very-long-post-title-', 'blog-a-very-long-post-title- 2', 'overview 2'])
  })

  it('builds a zip-based workbook with an overview and one tab per page', () => {
    const bytes = buildXlsx('example.com', [page('/'), page('/about')])
    const text = new TextDecoder().decode(bytes)
    expect(bytes[0]).toBe(0x50)
    expect(text).toContain('xl/worksheets/sheet3.xml')
    expect(text).toContain('<sheet name="Overview"')
    expect(text).toContain('<sheet name="about"')
    expect(text).not.toContain('xl/worksheets/sheet4.xml')
  })
})
