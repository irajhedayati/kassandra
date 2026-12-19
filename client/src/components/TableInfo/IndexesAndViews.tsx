/**
 * Table Info's Indexes and Views sections: the table's secondary indexes
 * (name, kind, target column and collection part, options) and the
 * materialized views built on it, each a link that opens the view in the
 * data browser. `indexedColumns` gives the column list its "indexed" marker.
 * With `onCreate` / `onDrop` (a writable profile, not a system keyspace),
 * the Indexes section has Create index and a Drop button on each index,
 * which asks for confirmation first (DropIndexDialog).
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { IndexImplementation, IndexInfo, SchemaChangeResult, ViewInfo } from '@kassandra/shared';
import { dropIndex } from '../../api/schema.js';
import { useEnterToConfirm } from '../../utils/useEnterToConfirm.js';

const KIND_LABEL: Record<IndexImplementation, string> = {
  secondary: 'Secondary',
  sai: 'SAI',
  sasi: 'SASI',
  custom: 'Custom',
};

/** `org.apache.cassandra.index.sasi.SASIIndex` → `SASIIndex`. */
const shortClass = (name: string) => name.split('.').pop() ?? name;

/** How an index reads in a sentence or tooltip: `orders_status (SAI)`. */
export const describeIndex = (index: IndexInfo) => `${index.name} (${KIND_LABEL[index.implementation]})`;

/** Column name → the indexes on it. */
export function indexedColumns(indexes: IndexInfo[]): Map<string, IndexInfo[]> {
  const byColumn = new Map<string, IndexInfo[]>();
  for (const index of indexes) byColumn.set(index.column, [...(byColumn.get(index.column) ?? []), index]);
  return byColumn;
}

/** The "indexed" marker of a column in the column list. */
export function IndexedMarker({ indexes }: { indexes: IndexInfo[] }) {
  return (
    <span
      title={`Indexed by ${indexes.map(describeIndex).join(', ')}`}
      className="ml-2 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 px-1.5 py-0.5 font-sans text-xs text-blue-800 dark:text-blue-200"
    >
      indexed
    </span>
  );
}

export function TableIndexes({
  indexes,
  onCreate,
  onDrop,
}: {
  indexes: IndexInfo[];
  /** Opens the Create index dialog; no button without it. */
  onCreate?: () => void;
  /** Asks to drop an index; no Drop buttons without it. */
  onDrop?: (index: IndexInfo) => void;
}) {
  return (
    <section aria-label="Indexes" className="mt-6 space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-600">
          Indexes <span className="font-normal text-slate-400">({indexes.length})</span>
        </h3>
        {onCreate && (
          <button
            type="button"
            onClick={onCreate}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
          >
            Create index
          </button>
        )}
      </div>
      {indexes.length === 0 ? (
        <p className="text-sm text-slate-500">This table has no secondary indexes.</p>
      ) : (
        <div className="overflow-x-auto rounded border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-600">
              <tr>
                <th className="px-3 py-2 font-semibold">Name</th>
                <th className="px-3 py-2 font-semibold">Kind</th>
                <th className="px-3 py-2 font-semibold">Target</th>
                <th className="px-3 py-2 font-semibold">Options</th>
                {onDrop && (
                  <th className="px-3 py-2 font-semibold">
                    <span className="sr-only">Actions</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {indexes.map((index) => {
                const options = Object.entries(index.options);
                return (
                  <tr key={index.name} className="border-t border-slate-200 align-top">
                    <td className="px-3 py-2 font-mono">{index.name}</td>
                    <td className="px-3 py-2">
                      {KIND_LABEL[index.implementation]}
                      {index.implementation === 'custom' && index.className && (
                        <span title={index.className} className="ml-1.5 font-mono text-xs text-slate-500">
                          {shortClass(index.className)}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <span className="font-mono">{index.column}</span>
                      {index.targetType && (
                        <span
                          title={`Indexes the ${index.targetType} of the collection`}
                          className="ml-2 rounded border border-slate-300 px-1.5 py-0.5 text-xs text-slate-600"
                        >
                          {index.targetType.toUpperCase()}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-slate-600">
                      {options.length === 0
                        ? '—'
                        : options.map(([name, value]) => (
                            <div key={name}>
                              {name} = {value}
                            </div>
                          ))}
                    </td>
                    {onDrop && (
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => onDrop(index)}
                          aria-label={`Drop ${index.name}`}
                          className="rounded border border-red-300 dark:border-red-800 bg-white px-2 py-0.5 text-xs text-red-700 dark:text-red-300 hover:bg-red-50"
                        >
                          Drop
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function TableViews({ views, onBrowse }: { views: ViewInfo[]; onBrowse: (view: string) => void }) {
  return (
    <section aria-label="Materialized views" className="mt-6 space-y-2">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-600">
        Materialized views <span className="font-normal text-slate-400">({views.length})</span>
      </h3>
      {views.length === 0 ? (
        <p className="text-sm text-slate-500">No materialized views are built on this table.</p>
      ) : (
        <ul className="space-y-1.5 text-sm">
          {views.map((view) => (
            <li key={view.name}>
              <button
                type="button"
                onClick={() => onBrowse(view.name)}
                title={`Open ${view.name} in the data browser`}
                className="font-mono font-medium text-blue-700 dark:text-blue-300 underline-offset-2 hover:underline"
              >
                {view.name}
              </button>
              {view.whereClause && (
                <span className="ml-2 font-mono text-xs text-slate-500">WHERE {view.whereClause}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Confirms dropping `index` (null: closed), then drops it and reloads the
 * table's schema, so Table Info no longer lists it. Dropping an index loses
 * no data, so a confirmation is enough (no typed name).
 */
export function DropIndexDialog({
  keyspace,
  table,
  index,
  onClose,
}: {
  keyspace: string;
  table: string;
  index: IndexInfo | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [result, setResult] = useState<SchemaChangeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mutation = useMutation({
    mutationFn: () => dropIndex(keyspace, table, index!.name),
    onSuccess: async (res) => {
      if (res.success) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['schema', keyspace, table] }),
          queryClient.invalidateQueries({ queryKey: ['schemaCql'] }),
        ]);
      }
      if (res.success && res.schemaAgreement) close();
      else setResult(res);
    },
    onError: (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
  });
  const close = () => {
    setResult(null);
    setError(null);
    mutation.reset();
    onClose();
  };
  const confirm = () => {
    if (!index || mutation.isPending || result) return;
    setError(null);
    mutation.mutate();
  };
  useEnterToConfirm(index !== null, confirm);
  if (!index) return null;

  const target = index.targetType ? `${index.targetType.toUpperCase()}(${index.column})` : index.column;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d243a]/40 dark:bg-black/60 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="drop-index-title" className="w-full max-w-md rounded bg-white p-6 shadow-lg">
        <h2 id="drop-index-title" className="text-lg font-semibold text-slate-900">
          Drop index <span className="font-mono text-base text-slate-500">{index.name}</span>?
        </h2>
        {result ? (
          <p
            className={`mt-3 rounded border px-3 py-2 text-sm ${
              result.success
                ? 'border-amber-200 dark:border-amber-900 bg-amber-50 text-amber-800 dark:text-amber-200'
                : 'border-red-300 dark:border-red-800 bg-red-50 text-red-800 dark:text-red-200'
            }`}
          >
            {result.message}
          </p>
        ) : (
          <div className="mt-3 space-y-2 text-sm text-slate-700">
            <p>
              The table's data stays. Queries that filter on <span className="font-mono">{target}</span> without the
              partition key will need <code>ALLOW FILTERING</code> again, and read every partition.
            </p>
            <pre className="overflow-x-auto rounded border border-slate-200 bg-slate-50 p-2 font-mono text-xs text-slate-800">
              DROP INDEX "{keyspace.replace(/"/g, '""')}"."{index.name.replace(/"/g, '""')}";
            </pre>
          </div>
        )}
        {error && (
          <div className="mt-3 rounded border border-red-300 dark:border-red-800 bg-red-50 p-2 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={close}
            disabled={mutation.isPending}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            {result ? 'Close' : 'Cancel'}
          </button>
          {!result && (
            <button
              type="button"
              onClick={confirm}
              disabled={mutation.isPending}
              className="rounded bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
            >
              {mutation.isPending ? 'Dropping…' : 'Drop index'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
