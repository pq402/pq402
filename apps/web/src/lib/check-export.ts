import type { BatchResult } from './check-batch';

/** The files that the batch report offers. Both are made in the browser from the answer already on screen. */

/** Lamports as decimal SOL, with no separators, so a spreadsheet reads it as a number. */
export function plainSol(lamports: number): string {
  const digits = BigInt(Math.round(lamports)).toString().padStart(10, '0');
  return `${digits.slice(0, -9)}.${digits.slice(-9)}`.replace(/\.?0+$/, '');
}

/** Quoted when CSV needs it. A cell that a spreadsheet would run as a formula starts with an apostrophe instead. */
export function csvCell(value: string | number | null): string {
  let text = value === null ? '' : String(value);
  if (/^[\s\uFEFF]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/.test(text)) text = `'${text}`;
  return /[",\r\n;\t]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const HEAD = ['address', 'grade', 'verdict', 'account', 'sol', 'lamports', 'reasons', 'checked_at', 'source', 'rubric_version', 'rubric'];

/** One row for each address. Every row repeats the time, source and rubric, so it still says where it came from after sorting or merging. */
export function toCsv({ results, checkedAt, source, rubric }: BatchResult): string {
  const rows = results.map(({ address, grade, verdict, kind, lamports, reasons }) => [
    address, grade, verdict, kind, lamports === null ? null : plainSol(lamports), lamports === null ? null : BigInt(Math.round(lamports)).toString(),
    // Some spreadsheets misread curly apostrophes in a file without a byte order mark.
    reasons.map(({ term, detail }) => `${term}: ${detail.replace(/\.$/, '')}`).join('; ').replaceAll('’', "'"),
    checkedAt, source, rubric.version, rubric.url,
  ]);
  return [HEAD, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export const toJson = (result: BatchResult) => `${JSON.stringify(result, null, 2)}\n`;

export const exportName = (checkedAt: string, type: 'csv' | 'json') => `pq402-batch-audit-${checkedAt.slice(0, 16).replaceAll(':', '')}Z.${type}`;
