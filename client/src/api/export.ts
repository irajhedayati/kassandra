/**
 * File export: `POST /api/data/:ks/:t/export` and `POST /api/cql/export`
 * stream the file; `fetchExport` reads it as it arrives, reporting how many
 * rows it holds so far, and returns it with the server's file name.
 *
 * Aborting `signal` cancels the request, which also stops the server's paging.
 * A refused request (bad column, parameter, statement) rejects with the
 * server's message; a download that breaks off rejects too, rather than
 * returning a partial file.
 */
import {
  ROW_FORMAT_FILE,
  createRowCounter,
  type CqlExportRequest,
  type DataExportRequest,
  type RowFormat,
} from '@kassandra/shared';
import { ApiError, sessionHeaders } from './client.js';

export type ExportTarget =
  | { kind: 'table'; keyspace: string; table: string; request: Omit<DataExportRequest, 'format' | 'maxRows'> }
  | { kind: 'cql'; request: Omit<CqlExportRequest, 'format' | 'maxRows'> };

export interface ExportFile {
  blob: Blob;
  fileName: string;
  rows: number;
}

export interface ExportOptions {
  format: RowFormat;
  maxRows?: number;
  signal?: AbortSignal;
  /** Rows received so far, after each chunk. */
  onProgress?: (rows: number) => void;
}

function exportPath(target: ExportTarget): string {
  return target.kind === 'table'
    ? `/api/data/${encodeURIComponent(target.keyspace)}/${encodeURIComponent(target.table)}/export`
    : '/api/cql/export';
}

/** The file name in a `Content-Disposition` header, or null when it has none. */
export function fileNameOf(disposition: string | null): string | null {
  if (!disposition) return null;
  const extended = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(disposition);
  if (extended) {
    try {
      return decodeURIComponent(extended[2]!.trim());
    } catch {
      // Fall back to the plain parameter.
    }
  }
  const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i.exec(disposition);
  if (!plain) return null;
  return plain[1] !== undefined ? plain[1].replace(/\\(.)/g, '$1') : plain[2]!.trim();
}

/** The server's message from a refused export (`{ success: false }` or `{ ok: false }`). */
async function refusal(res: Response): Promise<ApiError> {
  try {
    const json = (await res.json()) as { message?: unknown };
    if (typeof json.message === 'string') return new ApiError(json.message, res.status);
  } catch {
    // Not JSON.
  }
  return new ApiError(`Export failed (HTTP ${res.status})`, res.status);
}

export async function fetchExport(target: ExportTarget, options: ExportOptions): Promise<ExportFile> {
  const { format, maxRows, signal, onProgress } = options;
  const res = await fetch(exportPath(target), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...sessionHeaders() },
    body: JSON.stringify({ ...target.request, format, ...(maxRows === undefined ? {} : { maxRows }) }),
    signal,
  });
  if (!res.ok) throw await refusal(res);

  const fileName =
    fileNameOf(res.headers.get('content-disposition')) ?? `export.${ROW_FORMAT_FILE[format].extension}`;
  const type = res.headers.get('content-type') ?? ROW_FORMAT_FILE[format].mimeType;
  const parts: Uint8Array[] = [];
  const count = createRowCounter(format);
  const decoder = new TextDecoder();
  let rows = 0;

  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      rows = count(decoder.decode(value, { stream: true }));
      onProgress?.(rows);
    }
  } else {
    const bytes = new Uint8Array(await res.arrayBuffer());
    parts.push(bytes);
    rows = count(decoder.decode(bytes));
    onProgress?.(rows);
  }
  return { blob: new Blob(parts as BlobPart[], { type }), fileName, rows };
}

/** Hands `blob` to the browser as a download named `fileName`. */
export function saveFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser a moment to start the download before letting go of the data.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
