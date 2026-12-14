/**
 * Row encoders shared by the copy buttons (client) and file export (server),
 * so a copy and an export of the same rows produce the same text.
 *
 * An encoder is streaming: `header()` once, `rows(batch)` for each batch of
 * rows, then `footer()` once. The concatenation of those chunks is the same,
 * whatever the batches, as `encodeRows()` over all the rows at once.
 *
 * Cell values are the `CqlValue`s the server sends (blobs, timestamps, UUIDs
 * and such are already strings). In the text formats (MD, CSV, TSV) null is an
 * empty cell, strings, numbers and booleans are written as they are, and
 * collections and UDTs are written as JSON. In JSON and NDJSON each row is an
 * object with one key per column, in column order, a missing value being null.
 *
 * MD, CSV, TSV and JSON separate lines with `\n` and have no final newline;
 * NDJSON ends every row, the last one included, with `\n`.
 */
import type { Row, RowMeta } from './types/query.js';

export const ROW_FORMATS = ['MD', 'CSV', 'TSV', 'JSON', 'NDJSON'] as const;

export type RowFormat = (typeof ROW_FORMATS)[number];

/** File extension and MIME type of each format. */
export const ROW_FORMAT_FILE: Record<RowFormat, { extension: string; mimeType: string }> = {
  MD: { extension: 'md', mimeType: 'text/markdown' },
  CSV: { extension: 'csv', mimeType: 'text/csv' },
  TSV: { extension: 'tsv', mimeType: 'text/tab-separated-values' },
  JSON: { extension: 'json', mimeType: 'application/json' },
  NDJSON: { extension: 'ndjson', mimeType: 'application/x-ndjson' },
};

export interface RowEncoder {
  /** Text before the first row (column names for MD/CSV/TSV, `[` for JSON). */
  header(): string;
  /** Text for the next batch of rows; empty for an empty batch. */
  rows(batch: readonly Row[]): string;
  /** Text after the last row. */
  footer(): string;
}

/** A cell as text, for the MD, CSV and TSV formats. */
export function cellText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Text formats: the header lines, then one line per row (its cells as `cellText`). */
function lineEncoder(
  columns: readonly string[],
  header: string,
  line: (cells: readonly string[]) => string,
): RowEncoder {
  return {
    header: () => header,
    rows: (batch) => batch.map((r) => `\n${line(columns.map((c) => cellText(r[c])))}`).join(''),
    footer: () => '',
  };
}

function rowObject(columns: readonly string[], row: Row): Row {
  return Object.fromEntries(columns.map((c) => [c, row[c] ?? null]));
}

/** `JSON.stringify(rows, null, 2)`, one row at a time. */
function jsonEncoder(columns: readonly string[]): RowEncoder {
  let started = false;
  return {
    header: () => '[',
    rows: (batch) =>
      batch
        .map((r) => {
          const item = JSON.stringify(rowObject(columns, r), null, 2).replace(/\n/g, '\n  ');
          const prefix = started ? ',\n  ' : '\n  ';
          started = true;
          return prefix + item;
        })
        .join(''),
    footer: () => (started ? '\n]' : ']'),
  };
}

function ndjsonEncoder(columns: readonly string[]): RowEncoder {
  return {
    header: () => '',
    rows: (batch) => batch.map((r) => `${JSON.stringify(rowObject(columns, r))}\n`).join(''),
    footer: () => '',
  };
}

/** A new encoder for one stream of rows; JSON's is stateful, so use one per stream. */
export function createRowEncoder(format: RowFormat, columns: readonly string[]): RowEncoder {
  switch (format) {
    case 'MD': {
      const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      const line = (cells: readonly string[]) => `| ${cells.map(esc).join(' | ')} |`;
      return lineEncoder(columns, `${line(columns)}\n${line(columns.map(() => '---'))}`, line);
    }
    case 'CSV': {
      const esc = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
      const line = (cells: readonly string[]) => cells.map(esc).join(',');
      return lineEncoder(columns, line(columns), line);
    }
    case 'TSV': {
      const esc = (s: string) => s.replace(/[\t\r\n]+/g, ' ');
      const line = (cells: readonly string[]) => cells.map(esc).join('\t');
      return lineEncoder(columns, line(columns), line);
    }
    case 'JSON':
      return jsonEncoder(columns);
    case 'NDJSON':
      return ndjsonEncoder(columns);
  }
}

/** All of `rows` in `format`, in one string. */
export function encodeRows(format: RowFormat, columns: readonly string[], rows: readonly Row[]): string {
  const encoder = createRowEncoder(format, columns);
  return encoder.header() + encoder.rows(rows) + encoder.footer();
}

/**
 * The column names with the data browser's TTL / write time toggle on:
 * `<column>.ttl` and `<column>.writetime` after each column in `withMeta`.
 */
export function metaColumnNames(columns: readonly string[], withMeta: ReadonlySet<string>): string[] {
  return columns.flatMap((c) => (withMeta.has(c) ? [c, `${c}.ttl`, `${c}.writetime`] : [c]));
}

/**
 * The columns and rows to copy or export with the toggle on: `<column>.ttl`
 * (seconds) and `<column>.writetime` (microseconds since the epoch) after each
 * column in `withMeta`, null for a cell that has none.
 */
export function withMetaColumns(
  columns: readonly string[],
  rows: readonly Row[],
  withMeta: ReadonlySet<string>,
  metaOf: (row: Row, index: number) => RowMeta | undefined,
): { columns: string[]; rows: Row[] } {
  return {
    columns: metaColumnNames(columns, withMeta),
    rows: rows.map((row, i) => {
      const meta = metaOf(row, i);
      const copy: Row = {};
      for (const c of columns) {
        copy[c] = row[c] ?? null;
        if (!withMeta.has(c)) continue;
        copy[`${c}.ttl`] = meta?.[c]?.ttl ?? null;
        copy[`${c}.writetime`] = meta?.[c]?.writetime ?? null;
      }
      return copy;
    }),
  };
}

/**
 * Counts the rows in the text of a `format` encoding as it arrives, chunk by
 * chunk, however the text is split: call it with each chunk and it returns the
 * rows seen so far. A row counts once the line break before it has arrived
 * (MD, CSV, TSV), its opening `{` (JSON), or the line break that ends it
 * (NDJSON). For a download's progress, where only the bytes are at hand.
 *
 * It relies on the encoders' layout: MD, CSV and TSV start every row with a
 * line break (CSV's quoted cells may hold more), JSON starts every row with a
 * line holding `{` after exactly two spaces (string values can't hold a line
 * break), and NDJSON ends every row with one.
 */
export function createRowCounter(format: RowFormat): (chunk: string) => number {
  let breaks = 0;
  let quoted = false;
  // JSON: spaces since the last line break, or -1 once the line has anything else.
  let indent = -1;
  let rows = 0;
  return (chunk) => {
    for (const ch of chunk) {
      switch (format) {
        case 'CSV':
          if (ch === '"') quoted = !quoted;
          else if (ch === '\n' && !quoted) breaks++;
          break;
        case 'JSON':
          if (ch === '\n') indent = 0;
          else if (ch === ' ' && indent >= 0) indent++;
          else {
            if (ch === '{' && indent === 2) rows++;
            indent = -1;
          }
          break;
        default:
          if (ch === '\n') breaks++;
      }
    }
    if (format === 'JSON') return rows;
    // MD's header is two lines: its own break isn't a row's.
    return format === 'MD' ? Math.max(0, breaks - 1) : breaks;
  };
}
