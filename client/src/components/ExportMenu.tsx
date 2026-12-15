/**
 * "Export" button next to the copy buttons, above the data grid and the CQL
 * results. Opens a small panel to pick the format (CSV, TSV, JSON, NDJSON) and
 * an optional row limit, then downloads every page from the server (see
 * `api/export.ts`), showing the rows received so far with **Cancel**, which
 * aborts the request and so the server's paging. The file keeps the server's
 * name (`<keyspace>.<table>-<date>.<ext>`).
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { RowFormat } from '@kassandra/shared';
import { fetchExport, saveFile, type ExportTarget } from '../api/export.js';

type ExportFormat = Extract<RowFormat, 'CSV' | 'TSV' | 'JSON' | 'NDJSON'>;
const FORMATS: { value: ExportFormat; label: string; hint: string }[] = [
  { value: 'CSV', label: 'CSV', hint: 'Comma-separated, a header line first' },
  { value: 'TSV', label: 'TSV', hint: 'Tab-separated, a header line first' },
  { value: 'JSON', label: 'JSON', hint: 'One array of objects' },
  { value: 'NDJSON', label: 'NDJSON', hint: 'One JSON object per line' },
];

type Status =
  | { kind: 'idle' }
  | { kind: 'running'; rows: number }
  | { kind: 'done'; rows: number; fileName: string }
  | { kind: 'cancelled'; rows: number }
  | { kind: 'failed'; message: string };

interface Props {
  target: ExportTarget;
  disabled?: boolean;
  /** Extra line in the panel, e.g. what the export includes. */
  note?: string;
}

const rowsText = (n: number) => `${n.toLocaleString()} row${n === 1 ? '' : 's'}`;

export function ExportMenu({ target, disabled, note }: Props) {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<ExportFormat>('CSV');
  const [limit, setLimit] = useState('');
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const controllerRef = useRef<AbortController | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  // Leaving the page (another table, another tab) cancels a running export.
  useEffect(() => () => controllerRef.current?.abort(), []);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // A finished export's message goes away after a while; failures stay until the next export.
  useEffect(() => {
    if (status.kind !== 'done' && status.kind !== 'cancelled') return;
    const timer = setTimeout(() => setStatus({ kind: 'idle' }), 5000);
    return () => clearTimeout(timer);
  }, [status]);

  const trimmedLimit = limit.trim();
  const maxRows = trimmedLimit === '' ? undefined : Number(trimmedLimit);
  const limitValid = maxRows === undefined || (Number.isInteger(maxRows) && maxRows > 0);

  const start = async () => {
    if (!limitValid || controllerRef.current) return;
    setOpen(false);
    const controller = new AbortController();
    controllerRef.current = controller;
    let received = 0;
    setStatus({ kind: 'running', rows: 0 });
    try {
      const file = await fetchExport(target, {
        format,
        ...(maxRows === undefined ? {} : { maxRows }),
        signal: controller.signal,
        onProgress: (rows) => {
          received = rows;
          setStatus({ kind: 'running', rows });
        },
      });
      if (controller.signal.aborted) return;
      saveFile(file.blob, file.fileName);
      setStatus({ kind: 'done', rows: file.rows, fileName: file.fileName });
    } catch (err) {
      if (controller.signal.aborted) {
        setStatus({ kind: 'cancelled', rows: received });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      setStatus({
        kind: 'failed',
        message: received > 0 ? `Export failed after ${rowsText(received)}: ${message}` : message,
      });
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  };

  const cancel = () => {
    const controller = controllerRef.current;
    if (!controller) return;
    controller.abort();
    // The request may already be over; don't wait for it to say so.
    controllerRef.current = null;
    setStatus((s) => ({ kind: 'cancelled', rows: s.kind === 'running' ? s.rows : 0 }));
  };

  if (status.kind === 'running') {
    return (
      <div className="flex items-center gap-2 text-sm text-slate-600" role="status">
        <span>Exporting… {rowsText(status.rows)}</span>
        <button
          type="button"
          onClick={cancel}
          className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-100"
        >
          Cancel
        </button>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative flex items-center gap-2 text-sm">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title="Download every page as a file"
        className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Export <span aria-hidden="true">▾</span>
      </button>
      {status.kind === 'done' && (
        <span className="text-xs text-slate-500" role="status">
          Exported {rowsText(status.rows)} to {status.fileName}
        </span>
      )}
      {status.kind === 'cancelled' && (
        <span className="text-xs text-slate-500" role="status">
          Export cancelled
        </span>
      )}
      {status.kind === 'failed' && (
        <span className="text-xs text-red-700 dark:text-red-300" role="alert">
          {status.message}
        </span>
      )}
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="Export"
          className="absolute left-0 top-full z-30 mt-1 w-72 space-y-3 rounded border border-slate-200 bg-white p-3 text-slate-700 shadow-lg"
        >
          <fieldset>
            <legend className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Format</legend>
            <div className="space-y-1">
              {FORMATS.map((f) => (
                <div key={f.value} className="flex items-baseline gap-2">
                  <label className="flex items-baseline gap-2 font-medium">
                    <input
                      type="radio"
                      name={`${panelId}-format`}
                      value={f.value}
                      checked={format === f.value}
                      onChange={() => setFormat(f.value)}
                      aria-describedby={`${panelId}-${f.value}`}
                    />
                    {f.label}
                  </label>
                  <span id={`${panelId}-${f.value}`} className="text-xs text-slate-500">
                    {f.hint}
                  </span>
                </div>
              ))}
            </div>
          </fieldset>
          <label className="block">
            <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500">Row limit</span>
            <input
              type="number"
              min={1}
              step={1}
              inputMode="numeric"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void start();
              }}
              placeholder="All rows"
              aria-invalid={!limitValid}
              className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm"
            />
            {!limitValid && <span className="mt-1 block text-xs text-red-700 dark:text-red-300">A whole number above 0</span>}
          </label>
          {note && <p className="text-xs text-slate-500">{note}</p>}
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void start()}
              disabled={!limitValid}
              className="rounded bg-blue-600 px-3 py-1 text-sm text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Download
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
