/**
 * Show CQL: the statements of the keyspace (CREATE KEYSPACE, then its types,
 * functions and aggregates) or table (CREATE TABLE, then its indexes and
 * views), as the server rebuilds them from system_schema, in a read-only
 * editor with Copy and Open in CQL editor. A `{ name, cql }` target shows a
 * statement the caller already has (e.g. one type of the keyspace panel).
 * Esc closes it.
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Editor from '@monaco-editor/react';
import type { SchemaCql } from '@kassandra/shared';
import { getKeyspaceCql, getTableCql } from '../../api/schema.js';
import { useMonacoTheme } from '../../state/appearance.js';
import { useCqlDraft } from '../../state/cqlDraft.js';

/** The keyspace, or the table when `table` is set; or a given statement, titled "CQL for <name>". */
export type ShowCqlTarget = { keyspace: string; table?: string } | { name: string; cql: string };

interface Props {
  /** What to show; null when closed. */
  target: ShowCqlTarget | null;
  onClose: () => void;
}

export function ShowCqlDialog({ target, onClose }: Props) {
  const monacoTheme = useMonacoTheme();
  const pushQuery = useCqlDraft((s) => s.pushQuery);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);

  const fromServer = target !== null && 'keyspace' in target ? target : null;
  const cqlQuery = useQuery<SchemaCql>({
    queryKey: ['schemaCql', fromServer?.keyspace, fromServer?.table ?? null],
    queryFn: () =>
      fromServer!.table === undefined
        ? getKeyspaceCql(fromServer!.keyspace)
        : getTableCql(fromServer!.keyspace, fromServer!.table),
    enabled: fromServer !== null,
    // The schema may have changed since the last look: fetch it on every open.
    staleTime: 0,
    gcTime: 0,
  });

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const open = target !== null;

  useEffect(() => {
    setCopyStatus(null);
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open, fromServer?.keyspace, fromServer?.table, target !== null && 'cql' in target ? target.cql : null]);

  if (!target) return null;

  const cql = 'cql' in target ? target.cql : cqlQuery.data?.cql;
  const name =
    'name' in target
      ? target.name
      : target.table === undefined
        ? `keyspace ${target.keyspace}`
        : `${target.keyspace}.${target.table}`;
  const loading = fromServer !== null && cqlQuery.isPending;
  const failed = fromServer !== null && cqlQuery.isError;

  const copy = async () => {
    if (cql === undefined) return;
    try {
      await navigator.clipboard.writeText(cql);
      setCopyStatus('Copied');
    } catch {
      setCopyStatus('Copy failed');
    }
  };

  const openInEditor = () => {
    if (cql === undefined) return;
    pushQuery(cql);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d243a]/40 dark:bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="show-cql-title"
        className="flex max-h-full w-full max-w-4xl flex-col rounded bg-white p-6 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="show-cql-title" className="text-lg font-semibold text-slate-900">
          CQL for {name}
        </h2>
        <div className="mt-4 overflow-hidden rounded border border-slate-200">
          {loading ? (
            <p className="px-3 py-6 text-center text-sm text-slate-500">Loading…</p>
          ) : failed ? (
            <p className="bg-red-50 px-3 py-6 text-center text-sm text-red-700 dark:text-red-300">
              Failed to load the CQL: {cqlQuery.error?.message}
            </p>
          ) : (
            <Editor
              height="60vh"
              defaultLanguage="sql"
              language="sql"
              theme={monacoTheme}
              value={cql}
              options={{
                readOnly: true,
                domReadOnly: true,
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                fontSize: 13,
                automaticLayout: true,
                wordWrap: 'on',
              }}
            />
          )}
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          {copyStatus && (
            <span role="status" className="mr-auto text-sm text-slate-500">
              {copyStatus}
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
          >
            Close
          </button>
          <button
            type="button"
            onClick={() => void copy()}
            disabled={cql === undefined}
            className="rounded border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Copy
          </button>
          <button
            type="button"
            onClick={openInEditor}
            disabled={cql === undefined}
            className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-400"
          >
            Open in CQL editor
          </button>
        </div>
      </div>
    </div>
  );
}
