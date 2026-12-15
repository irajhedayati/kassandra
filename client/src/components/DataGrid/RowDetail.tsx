/**
 * Row detail panel. Rendered inline below the data grid (not a modal) as a
 * disabled (read-only) form with Edit / Delete action buttons.
 *
 *   - Edit  → swaps the read-only view for the UpdateForm (Lane D).
 *   - Delete → opens ConfirmDelete; on confirm, calls deleteRow, invalidates
 *              the data query, and closes the panel.
 *
 * With a read-only connection profile, or for a materialized view (which
 * Cassandra writes from its base table), there is no Edit or Delete (the
 * server refuses them too), only the view and a note saying why.
 *
 * With the grid's TTL / write time toggle on (`cellMeta` given), the view also
 * lists the write time and remaining TTL of every column.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ColumnMetadata, Row, RowMeta, TableSchema } from '@kassandra/shared';
import { supportsTtlWritetime } from '@kassandra/shared';
import { deleteRow } from '../../api/data.js';
import { ApiError } from '../../api/client.js';
import { ConfirmDelete } from '../Dialogs/ConfirmDelete.js';
import { DynamicForm } from '../Forms/DynamicForm.js';
import { UpdateForm } from '../Forms/UpdateForm.js';
import { useEnterToConfirm } from '../../utils/useEnterToConfirm.js';
import { useConnectionStatus } from '../../state/connection.js';
import { cellMetaTitle, formatTtl, formatWritetime } from '../../utils/cellMeta.js';

interface Props {
  open: boolean;
  keyspace: string;
  table: string;
  schema: TableSchema;
  row: Row | null;
  onClose: () => void;
  metadata?: Record<string, ColumnMetadata>;
  /**
   * TTL / write time of the row's cells, when the grid's toggle is on (null
   * while they load); undefined when it is off.
   */
  cellMeta?: RowMeta | null;
}

export function RowDetail(props: Props) {
  const { open, keyspace, table, schema, row, onClose, metadata, cellMeta } = props;
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const profileReadOnly = !!useConnectionStatus().data?.readOnly;
  // The grid's schema of a materialized view carries its definition.
  const view = schema.view ?? null;
  const readOnly = profileReadOnly || view !== null;

  useEffect(() => {
    if (open) {
      panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [open, row]);

  useEffect(() => {
    setMode('view');
  }, [row, readOnly]);

  const primaryKeys = useMemo<Row>(() => {
    if (!row) return {};
    const out: Row = {};
    for (const col of schema.columns) {
      if (col.kind === 'partition_key' || col.kind === 'clustering') {
        const v = row[col.name];
        out[col.name] = v ?? null;
      }
    }
    return out;
  }, [row, schema.columns]);

  // DynamicForm/UpdateForm seed their internal state once from `initial`
  // and never resync it — force a remount when the selected row changes
  // (identified by primary key) so a new row's data actually replaces the
  // previous one instead of leaving stale form state on screen.
  const rowKey = useMemo(() => JSON.stringify(primaryKeys), [primaryKeys]);

  const deleteMutation = useMutation({
    mutationFn: () => deleteRow(keyspace, table, primaryKeys),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['data', keyspace, table] });
      setConfirming(false);
      setDeleteError(null);
      onClose();
    },
    onError: (err: unknown) => {
      setDeleteError(err instanceof ApiError ? err.message : String(err));
    },
  });

  // Option/Alt+D opens the delete confirmation (Enter then confirms it).
  // Matched on `code` because Option+D types a different character on macOS.
  const canDelete = open && !!row && mode === 'view' && !confirming && !readOnly;
  useEffect(() => {
    if (!canDelete) return;
    const handler = (e: KeyboardEvent) => {
      if (e.code !== 'KeyD' || e.shiftKey || e.metaKey || e.ctrlKey || !e.altKey) return;
      e.preventDefault();
      setDeleteError(null);
      setConfirming(true);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [canDelete]);

  if (!open || !row) return null;

  return (
    <>
      <div ref={panelRef} className="flex flex-col rounded border border-slate-200 bg-white shadow-sm">
        <header className="flex items-center justify-between border-b border-slate-200 px-6 py-3">
          <h2 className="text-lg font-semibold text-slate-900">
            {mode === 'edit' ? 'Edit row' : 'Row detail'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close"
          >
            ×
          </button>
        </header>

        <div className="p-6">
          {mode === 'view' ? (
            <DynamicForm key={rowKey} schema={schema} mode="update" initial={row} metadata={metadata} onSubmit={() => {}} readOnly />
          ) : (
            <UpdateForm
              key={rowKey}
              keyspace={keyspace}
              table={table}
              initial={row}
              metadata={metadata}
              onSuccess={async () => {
                await queryClient.invalidateQueries({ queryKey: ['data', keyspace, table] });
                setMode('view');
                onClose();
              }}
              onCancel={() => setMode('view')}
            />
          )}
          {mode === 'view' && cellMeta !== undefined && <CellMetaTable schema={schema} meta={cellMeta} />}
        </div>

        {mode === 'view' && readOnly && (
          <footer className="border-t border-slate-200 px-6 py-3 text-sm text-slate-500">
            {view
              ? `${table} is a materialized view, which Cassandra keeps in sync with its base table ${view.baseTable}: edit or delete the row there.`
              : "This connection profile is read-only, so rows can't be edited or deleted."}
          </footer>
        )}
        {mode === 'view' && !readOnly && (
          <footer className="flex items-center justify-end gap-2 border-t border-slate-200 px-6 py-3">
            <button
              type="button"
              onClick={() => {
                setDeleteError(null);
                setConfirming(true);
              }}
              className="rounded border border-red-300 dark:border-red-800 bg-white px-3 py-1.5 text-sm text-red-700 dark:text-red-300 hover:bg-red-50"
            >
              Delete
              <kbd className="ml-1.5 text-xs text-red-400" title="Option+D / Alt+D">⌥D</kbd>
            </button>
            <button
              type="button"
              onClick={() => setMode('edit')}
              className="rounded border border-blue-600 bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700"
            >
              Edit
            </button>
          </footer>
        )}
      </div>

      <ConfirmDelete
        open={confirming && !readOnly}
        keys={primaryKeys}
        loading={deleteMutation.isPending}
        errorMessage={deleteError}
        onCancel={() => {
          setConfirming(false);
          setDeleteError(null);
        }}
        onConfirm={() => {
          setDeleteError(null);
          deleteMutation.mutate();
        }}
      />
    </>
  );
}

const NOT_AVAILABLE =
  'Cassandra keeps no TTL or write time for key columns, counters and non-frozen collections';

/** Write time and TTL of every column of the row. */
function CellMetaTable({ schema, meta }: { schema: TableSchema; meta: RowMeta | null }) {
  return (
    <section className="mt-6" aria-labelledby="row-detail-cell-meta">
      <h3 id="row-detail-cell-meta" className="mb-2 text-sm font-semibold text-slate-900">
        TTL and write time
      </h3>
      <table className="min-w-full text-sm">
        <thead className="text-left text-xs uppercase text-slate-600">
          <tr>
            <th className="border-b border-slate-200 py-1 pr-4 font-medium">Column</th>
            <th className="border-b border-slate-200 py-1 pr-4 font-medium">Write time</th>
            <th className="border-b border-slate-200 py-1 font-medium">TTL</th>
          </tr>
        </thead>
        <tbody>
          {schema.columns.map((col) => {
            const cell = meta?.[col.name];
            return (
              <tr key={col.name} className="border-b border-slate-100">
                <td className="py-1 pr-4 text-slate-800">{col.name}</td>
                {!supportsTtlWritetime(col) ? (
                  <td colSpan={2} className="py-1 text-slate-400" title={NOT_AVAILABLE}>
                    n/a
                  </td>
                ) : !cell ? (
                  <td colSpan={2} className="py-1 text-slate-400">
                    …
                  </td>
                ) : (
                  <>
                    <td className="py-1 pr-4 text-slate-800" title={cellMetaTitle(cell)}>
                      {cell.writetime === null ? (
                        <span className="text-slate-400">none</span>
                      ) : (
                        formatWritetime(cell.writetime)
                      )}
                    </td>
                    <td className="py-1 text-slate-800" title={cellMetaTitle(cell)}>
                      {formatTtl(cell.ttl)}
                    </td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
