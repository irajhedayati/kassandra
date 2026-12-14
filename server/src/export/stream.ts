/**
 * File export: reads a result page by page and writes each page to the
 * response as soon as it arrives, so memory stays flat however large the
 * table. Used by `POST /api/data/:ks/:t/export` and `POST /api/cql/export`.
 *
 * The first page is read before anything is sent, so a bad request (unknown
 * column, invalid filter or parameter, Cassandra refusing the query) is still
 * an ordinary JSON error (`{ success: false, message }`). After that the status
 * is 200 and the headers are gone; a later failure destroys the response, so
 * the download fails instead of ending as a silently truncated file.
 *
 * Paging stops when the client disconnects (the response closes before it is
 * finished): no further page is requested.
 */
import type { Response } from 'express';
import { createRowEncoder, maskCql, ROW_FORMAT_FILE, type Row, type RowFormat } from '@kassandra/shared';

/** Rows read per Cassandra page. */
export const EXPORT_FETCH_SIZE = 1000;

export interface ExportPage {
  /** Column names, in order; the first page's are the file's header. */
  columns: string[];
  rows: Row[];
  /** Base64 paging state of the next page, or null after the last one. */
  pagingState: string | null;
}

export interface ExportOptions {
  format: RowFormat;
  /** File name without the date and extension, e.g. `ks.t`. */
  baseName: string;
  /** Stop after this many rows; unset exports every row. */
  maxRows?: number;
  /** Reads one page: the first with `pagingState` null. */
  fetchPage: (pagingState: string | null, fetchSize: number) => Promise<ExportPage>;
  /** Today, for the file name; a parameter for tests. */
  now?: Date;
}

export interface ExportOutcome {
  rows: number;
  /** The client went away before the end. */
  aborted: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `<baseName>-<yyyy-mm-dd>.<ext>`, the date in the server's local time. */
export function exportFileName(baseName: string, format: RowFormat, now = new Date()): string {
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  // Keep the name usable as a file name on every OS.
  const safe = baseName.replace(/[/\\:*?"<>|\x00-\x1f]/g, '_');
  return `${safe}-${date}.${ROW_FORMAT_FILE[format].extension}`;
}

const IDENT = String.raw`"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_]*`;
const unquote = (ident: string) =>
  ident.startsWith('"') ? ident.slice(1, -1).replace(/""/g, '"') : ident.toLowerCase();

/**
 * The `<keyspace>.<table>` a SELECT reads, for its file name; the keyspace
 * defaults to `keyspace` (the connection's), and `query` when there is no table.
 */
export function selectBaseName(select: string, keyspace?: string | null): string {
  const from = /\bFROM\s+/i.exec(maskCql(select));
  if (!from) return 'query';
  const rest = select.slice(from.index + from[0].length);
  const target = new RegExp(`^(${IDENT})(?:\\s*\\.\\s*(${IDENT}))?`).exec(rest);
  if (!target) return 'query';
  const [first, second] = [target[1]!, target[2]];
  if (second) return `${unquote(first)}.${unquote(second)}`;
  return keyspace ? `${keyspace}.${unquote(first)}` : unquote(first);
}

/** Sends an error as `{ success: false, message }` if nothing was sent yet; ends the response otherwise. */
export function sendExportError(res: Response, err: unknown): void {
  const status =
    typeof (err as { status?: unknown }).status === 'number' ? (err as { status: number }).status : 500;
  if (status >= 500) console.error('[kassandra] export error', err);
  if (res.headersSent) {
    res.destroy(err instanceof Error ? err : new Error(String(err)));
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  res.status(status).json({ success: false, message });
}

/** Streams every page (up to `maxRows` rows) to `res` in `format`, as an attachment. */
export async function streamExport(res: Response, options: ExportOptions): Promise<ExportOutcome> {
  const { format, maxRows, fetchPage } = options;
  let closed = false;
  res.once('close', () => {
    closed = !res.writableFinished;
  });

  const write = async (chunk: string) => {
    if (closed || chunk === '') return;
    if (res.write(chunk)) return;
    // Back-pressure: wait for the client to catch up (or go away).
    await new Promise<void>((resolve) => {
      const done = () => {
        res.off('drain', done);
        res.off('close', done);
        resolve();
      };
      res.on('drain', done);
      res.on('close', done);
    });
  };

  const fetchSize = (written: number) =>
    maxRows === undefined ? EXPORT_FETCH_SIZE : Math.min(EXPORT_FETCH_SIZE, maxRows - written);

  let page = await fetchPage(null, fetchSize(0));
  if (closed) return { rows: 0, aborted: true };

  const { mimeType } = ROW_FORMAT_FILE[format];
  res.status(200);
  res.attachment(exportFileName(options.baseName, format, options.now));
  res.setHeader('Content-Type', `${mimeType}; charset=utf-8`);
  res.setHeader('Cache-Control', 'no-store');

  const encoder = createRowEncoder(format, page.columns);
  let written = 0;
  try {
    await write(encoder.header());
    for (;;) {
      const rows = maxRows === undefined ? page.rows : page.rows.slice(0, maxRows - written);
      await write(encoder.rows(rows));
      written += rows.length;
      if (closed) return { rows: written, aborted: true };
      if (!page.pagingState || (maxRows !== undefined && written >= maxRows)) break;
      page = await fetchPage(page.pagingState, fetchSize(written));
      if (closed) return { rows: written, aborted: true };
    }
    await write(encoder.footer());
    res.end();
    return { rows: written, aborted: false };
  } catch (err) {
    sendExportError(res, err);
    return { rows: written, aborted: true };
  }
}
