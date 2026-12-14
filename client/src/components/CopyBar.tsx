/**
 * "Copy: MD CSV TSV JSON" button strip shared by the data grid and the CQL
 * results table. Encodes the given rows/columns with the shared row encoders
 * (the ones file export uses) and writes them to the clipboard.
 */
import { useState } from 'react';
import { encodeRows, type Row, type RowFormat } from '@kassandra/shared';

type Format = Extract<RowFormat, 'MD' | 'CSV' | 'TSV' | 'JSON'>;
const FORMATS: Format[] = ['MD', 'CSV', 'TSV', 'JSON'];

interface Props {
  columns: string[];
  rows: Row[];
}

export function CopyBar({ columns, rows }: Props) {
  const [status, setStatus] = useState<string | null>(null);

  const copy = async (format: Format) => {
    try {
      await navigator.clipboard.writeText(encodeRows(format, columns, rows));
      setStatus(`Copied ${format}`);
    } catch {
      setStatus('Copy failed');
    }
    setTimeout(() => setStatus(null), 1500);
  };

  return (
    <div className="flex items-center gap-2 text-sm text-slate-600">
      <span>Copy:</span>
      {FORMATS.map((f) => (
        <button
          key={f}
          type="button"
          onClick={() => void copy(f)}
          disabled={rows.length === 0}
          className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {f}
        </button>
      ))}
      {status && <span className="text-xs text-slate-500">{status}</span>}
    </div>
  );
}
