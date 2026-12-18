/**
 * Truncate table, Drop table and Drop keyspace, made hard to trigger by
 * accident: the dialog says what is lost, shows the statement (from the same
 * builders the server runs, so a table that can't be dropped says why), and
 * confirms only once the table or keyspace name is typed exactly (Enter
 * included).
 *
 * Afterwards the caches follow: a truncated table's rows reload; a dropped
 * table or keyspace is deselected (the sidebar's lists refresh), and a dropped
 * keyspace's favorite goes too. A failure, or a cluster that didn't agree on
 * the schema in time, is shown before the dialog closes.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  buildDropKeyspaceCql,
  buildDropTableCql,
  buildTruncateTableCql,
  type SchemaChangeResult,
  type TableList,
  type TableSchema,
} from '@kassandra/shared';
import { dropKeyspace, dropTable, listTables, truncateTable } from '../../api/schema.js';
import { useSelection } from '../../state/selection.js';
import { useEnterToConfirm } from '../../utils/useEnterToConfirm.js';

export type DestructiveAction =
  | { kind: 'truncate_table'; schema: TableSchema }
  | { kind: 'drop_table'; schema: TableSchema }
  | { kind: 'drop_keyspace'; keyspace: string };

interface Props {
  /** What to do; null when closed. */
  action: DestructiveAction | null;
  onClose: () => void;
}

const TITLE = { truncate_table: 'Truncate table', drop_table: 'Drop table', drop_keyspace: 'Drop keyspace' };
const CONFIRM = { truncate_table: 'Truncate', drop_table: 'Drop table', drop_keyspace: 'Drop keyspace' };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function DestructiveSchemaDialog({ action, onClose }: Props) {
  if (!action) return null;
  // Keyed so that typing for one object never carries over to another.
  const key = action.kind === 'drop_keyspace' ? action.keyspace : `${action.schema.keyspace}.${action.schema.table_name}`;
  return <Dialog key={`${action.kind}:${key}`} action={action} onClose={onClose} />;
}

function Dialog({ action, onClose }: { action: DestructiveAction; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { keyspace: selectedKeyspace, table: selectedTable, setKeyspace, setTable } = useSelection();
  const [typed, setTyped] = useState('');
  const [result, setResult] = useState<SchemaChangeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const keyspace = action.kind === 'drop_keyspace' ? action.keyspace : action.schema.keyspace;
  const table = action.kind === 'drop_keyspace' ? null : action.schema.table_name;
  const name = table ?? keyspace;
  const qualified = table ? `${keyspace}.${table}` : keyspace;

  // How much a dropped keyspace takes along, from the list the sidebar already loads.
  const tablesQuery = useQuery<TableList>({
    queryKey: ['schema', 'tables', keyspace],
    queryFn: () => listTables(keyspace),
    enabled: action.kind === 'drop_keyspace',
  });

  let cql = '';
  let refused: string | null = null;
  try {
    cql =
      action.kind === 'truncate_table'
        ? buildTruncateTableCql(keyspace, table!, action.schema)
        : action.kind === 'drop_table'
          ? buildDropTableCql(keyspace, table!, {}, action.schema)
          : buildDropKeyspaceCql(keyspace);
  } catch (err) {
    refused = err instanceof Error ? err.message : String(err);
  }

  const matches = typed === name;
  const mutation = useMutation({
    mutationFn: () =>
      action.kind === 'truncate_table'
        ? truncateTable(keyspace, table!)
        : action.kind === 'drop_table'
          ? dropTable(keyspace, table!)
          : dropKeyspace(keyspace),
    onSuccess: async (res) => {
      if (!res.success) {
        setResult(res);
        return;
      }
      await refreshLists();
      if (res.schemaAgreement) finish();
      else setResult(res);
    },
    onError: (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
  });

  /** Reload what the change made stale (the sidebar lists, a truncated table's rows). */
  async function refreshLists() {
    if (action.kind === 'truncate_table') {
      await queryClient.invalidateQueries({ queryKey: ['data', keyspace, table] });
    } else if (action.kind === 'drop_table') {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['schema', 'tables', keyspace] }),
        queryClient.invalidateQueries({ queryKey: ['schema', 'objects', keyspace] }),
      ]);
    } else {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['schema', 'keyspaces'] }),
        queryClient.invalidateQueries({ queryKey: ['favorites'] }),
      ]);
    }
  }

  /**
   * Close, moving the selection away from what was dropped. Done last: the
   * dialog lives in the view of that table or keyspace, which then goes away.
   */
  function finish() {
    if (action.kind === 'drop_table') {
      if (selectedKeyspace === keyspace && selectedTable === table) setTable(null);
      queryClient.removeQueries({ queryKey: ['schema', keyspace, table] });
    } else if (action.kind === 'drop_keyspace') {
      if (selectedKeyspace === keyspace) setKeyspace(null);
      queryClient.removeQueries({ queryKey: ['schema', 'tables', keyspace] });
      queryClient.removeQueries({ queryKey: ['schema', 'objects', keyspace] });
    }
    onClose();
  }

  const canConfirm = matches && refused === null && !mutation.isPending && result === null;
  const confirm = () => {
    if (!canConfirm) return;
    setError(null);
    mutation.mutate();
  };
  useEnterToConfirm(true, confirm);

  const tables = tablesQuery.data;
  const lost =
    action.kind === 'truncate_table'
      ? `Every row of ${qualified} is deleted on every node, and so are the rows of its materialized views. The table and its schema stay.`
      : action.kind === 'drop_table'
        ? `The table ${qualified} is deleted with all its rows and its indexes, and Kassandra forgets its column metadata.`
        : `The keyspace ${keyspace} is deleted with everything in it${
            tables ? ` (${plural(tables.tables.length, 'table')}${tables.views.length > 0 ? `, ${plural(tables.views.length, 'materialized view')}` : ''})` : ''
          }: all their data, and its types, functions and aggregates. Kassandra forgets it as a favorite and drops its column metadata.`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d243a]/40 dark:bg-black/60 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="destructive-title"
        className="w-full max-w-md rounded bg-white p-6 shadow-lg"
      >
        <h2 id="destructive-title" className="text-lg font-semibold text-slate-900">
          {TITLE[action.kind]} <span className="font-mono text-base text-slate-500">{qualified}</span>
        </h2>

        {result ? (
          <div className="mt-3 space-y-2 text-sm">
            {result.success ? (
              <>
                <p className="text-green-700 dark:text-green-300">Done.</p>
                <p className="rounded border border-amber-200 dark:border-amber-900 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                  {result.message}
                </p>
              </>
            ) : (
              <p className="rounded border border-red-300 dark:border-red-800 bg-red-50 px-3 py-2 text-red-800 dark:text-red-200">
                {result.message}
              </p>
            )}
          </div>
        ) : (
          <div className="mt-3 space-y-3 text-sm">
            <p className="text-slate-700">{lost}</p>
            <p className="font-medium text-red-700 dark:text-red-300">This can't be undone.</p>
            {action.kind === 'truncate_table' && (
              <p className="text-xs text-slate-500">
                Unless auto_snapshot is turned off, each node keeps a snapshot of the data it deletes.
              </p>
            )}
            {refused ? (
              <p className="rounded border border-amber-200 dark:border-amber-900 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                {refused}
              </p>
            ) : (
              <>
                <pre className="overflow-x-auto rounded border border-slate-200 bg-slate-50 p-2 font-mono text-xs text-slate-800">
                  {cql};
                </pre>
                <div>
                  <label className="mb-1 block text-sm text-slate-700" htmlFor="destructive-confirm">
                    Type <span className="select-all font-mono font-semibold">{name}</span> to confirm
                  </label>
                  <input
                    id="destructive-confirm"
                    autoFocus
                    autoComplete="off"
                    spellCheck={false}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    className="w-full rounded border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-800 focus:border-red-500 focus:outline-none focus:ring-2 focus:ring-red-500/20"
                  />
                </div>
              </>
            )}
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
            onClick={result?.success ? finish : onClose}
            disabled={mutation.isPending}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            {result ? 'Close' : 'Cancel'}
          </button>
          {!result && (
            <button
              type="button"
              onClick={confirm}
              disabled={!canConfirm}
              className="rounded bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {mutation.isPending ? 'Working…' : CONFIRM[action.kind]}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
