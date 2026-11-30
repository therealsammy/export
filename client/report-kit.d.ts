/**
 * Report downloads for every codewithsammy.com tool: a PDF drawn in the browser with jsPDF and a
 * CSV, both from one ReportDoc. Drawing in the browser means the PDF works the same under
 * `wrangler dev` and in production, costs no Browser Rendering minutes and no Worker CPU.
 *
 * Canonical copy: therealsammy/survey report-kit/. Build with `pnpm report-kit:build` and copy it
 * into a tool with `pnpm report-kit:sync ../readable ../export ...`. Do not edit the copies.
 */
import { jsPDF } from 'jspdf';
export type Status = 'pass' | 'warn' | 'fail' | 'info';
export interface Stat {
    label: string;
    value: string;
    status?: Status;
}
/** One row of the main findings table. Survey's report uses the same shape. */
export interface Finding {
    status: Status;
    item: string;
    /** A page URL, an engine name, or empty. Shown only when the doc sets `pageColumn`. */
    page?: string;
    value?: string;
    detail?: string;
    fix?: string;
}
export type CellValue = string | number | null | undefined | {
    text: string;
    status?: Status;
};
export interface Table {
    title: string;
    intro?: string;
    columns: string[];
    /** Relative column widths, for example [3, 1, 1]. */
    widths?: number[];
    rows: CellValue[][];
    /** Rows past this are left out of the PDF (the CSV keeps them all) with a note saying so. */
    pdfLimit?: number;
}
export interface TextBlock {
    title: string;
    intro?: string;
    text: string;
}
/** One tool's results inside a combined report (Survey). Parts with the same group sit under one heading. */
export interface Part {
    group?: string;
    code: string;
    label: string;
    note?: string;
    title: string;
    target?: string;
    stats?: Stat[];
    findings: Finding[];
    pageColumn?: string;
}
export interface ReportDoc {
    /** Tool name, for example "Readable". */
    tool: string;
    /** The tool's part code, for example "R-01". */
    code: string;
    /** The URL, domain or site the report is about. */
    target: string;
    /** The one-line result. */
    title: string;
    lede?: string;
    createdAt?: Date;
    stats?: Stat[];
    findings?: Finding[];
    findingsTitle?: string;
    /** Column heading for Finding.page ("Page", "Engine"). Leave out to hide the column. */
    pageColumn?: string;
    tables?: Table[];
    /** Raw text, such as an llms.txt file or JSON-LD, set in monospace. */
    texts?: TextBlock[];
    /** Per-tool sections after everything else, for combined reports. */
    parts?: Part[];
}
/** Keeps text drawable: accents fold to their base letter, other unknown characters become "?". */
export declare function printable(s: string, mono?: boolean): string;
/** RFC 4180 quoting, plus a leading quote on cells a spreadsheet would run as a formula. */
export declare function csvCell(v: CellValue): string;
export declare function toCsv(columns: string[], rows: CellValue[][]): string;
/** Findings as CSV rows, with the doc's stats as a leading summary row. */
export declare function findingsCsv(doc: ReportDoc): string;
/** A file name like "readable-example.com-2026-11-30". */
export declare function fileBase(tool: string, target: string, at?: Date): string;
export declare function saveFile(name: string, body: BlobPart, type: string): void;
export declare function downloadCsv(name: string, csv: string): void;
export interface PdfOptions {
    /** Where the TTF fonts live. Defaults to /fonts/. */
    fontBase?: string;
}
/** Builds the PDF. Split from downloadPdf so tests and scripts can check the bytes. */
export declare function buildPdf(doc: ReportDoc, opts?: PdfOptions): Promise<jsPDF>;
/** Builds the PDF and saves it. Fonts load from opts.fontBase (default /fonts/). */
export declare function downloadPdf(doc: ReportDoc, opts?: PdfOptions): Promise<void>;
