/**
 * Create an index (CQL CREATE INDEX) on a table, opened from Table Info (and,
 * with a column picked, from the data browser's ALLOW FILTERING hint).
 *
 * Pick a column (those that can't be indexed aren't offered), the part of a
 * collection to index, the kind (SAI first where the cluster supports it, see
 * GET /api/schema/capabilities), and a name, suggested as
 * `<table>_<column>_idx` until it is edited. The preview comes from the same
 * builder the server runs, so a problem is explained there and Create stays
 * disabled. The "?" button opens a guide on when an index helps and what it
 * costs. Afterwards the table's schema reloads, so Table Info lists the index.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCircleQuestion } from '@fortawesome/free-solid-svg-icons';
import {
  buildCreateIndexCql,
  indexTargetsFor,
  suggestIndexName,
  type ClusterCapabilities,
  type ColumnInfo,
  type CreateIndexKind,
  type CreateIndexTarget,
  type SchemaChangeResult,
  type TableSchema,
} from '@kassandra/shared';
import { createIndex, getCapabilities } from '../../api/schema.js';
import { OptionDropdown, type DropdownOption } from '../OptionDropdown.js';
import { useEnterToConfirm } from '../../utils/useEnterToConfirm.js';
import { inputClass } from './tableForm.js';

interface Props {
  open: boolean;
  /** The table as Table Info loaded it, with its indexes. */
  schema: TableSchema;
  /** The column to start with (e.g. the one the data browser's hint is about). */
  initialColumn?: string;
  /** Its target to start with, when the column's type allows it (e.g. `keys` for a CONTAINS KEY filter). */
  initialTarget?: CreateIndexTarget;
  onClose: () => void;
}

const DOCS_URL = 'https://cassandra.apache.org/doc/latest/cassandra/developing/cql/indexing/indexing-concepts.html';

const TARGET_LABEL: Record<CreateIndexTarget, { label: string; helperText: string }> = {
  column: { label: 'Column', helperText: 'The whole value' },
  values: { label: 'Values', helperText: 'Find rows by a value in the collection (CONTAINS)' },
  keys: { label: 'Keys', helperText: 'Find rows by a key of the map (CONTAINS KEY)' },
  entries: { label: 'Entries', helperText: 'Find rows by a key and value of the map (m[key] = value)' },
  full: { label: 'Full value', helperText: 'Find rows by the whole frozen collection' },
};

/** Columns Cassandra can index: not counters, and not a lone partition key column. */
function indexableColumns(schema: TableSchema): ColumnInfo[] {
  const partitionKeys = schema.columns.filter((c) => c.kind === 'partition_key').length;
  return schema.columns.filter(
    (c) => c.cql_type.trim().toLowerCase() !== 'counter' && !(c.kind === 'partition_key' && partitionKeys === 1),
  );
}

/** The suggested name: Cassandra's `<table>_<column>_idx`, with the target for a map's keys or entries. */
function suggestedName(table: string, column: string, target: CreateIndexTarget): string {
  return target === 'keys' || target === 'entries'
    ? suggestIndexName(table, `${column}_${target}`)
    : suggestIndexName(table, column);
}

export function CreateIndexDialog({ open, schema, initialColumn, initialTarget, onClose }: Props) {
  const queryClient = useQueryClient();
  const { keyspace, table_name: table } = schema;
  const columns = indexableColumns(schema);
  const start = columns.find((c) => c.name === initialColumn) ?? columns.find((c) => c.kind === 'regular') ?? columns[0];

  const capabilitiesQuery = useQuery<ClusterCapabilities>({
    queryKey: ['schema', 'capabilities'],
    queryFn: getCapabilities,
    enabled: open,
    staleTime: Infinity,
  });
  const capabilities = capabilitiesQuery.data;
  const sai = capabilities?.sai ?? false;
  const version = capabilities?.dseVersion ? `DSE ${capabilities.dseVersion}` : (capabilities?.releaseVersion ?? null);

  const [column, setColumn] = useState(start?.name ?? '');
  const [target, setTarget] = useState<CreateIndexTarget>(() => {
    const allowed = start ? indexTargetsFor(start.cql_type) : ['column' as const];
    return initialTarget && allowed.includes(initialTarget) ? initialTarget : allowed[0]!;
  });
  // Null until the capabilities arrive (then SAI where supported), or until picked.
  const [chosenKind, setKind] = useState<CreateIndexKind | null>(null);
  const kind: CreateIndexKind = chosenKind ?? (sai ? 'sai' : 'secondary');
  const [name, setName] = useState(start ? suggestedName(table, start.name, target) : '');
  const [nameEdited, setNameEdited] = useState(false);
  const [ifNotExists, setIfNotExists] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [result, setResult] = useState<SchemaChangeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selected = schema.columns.find((c) => c.name === column);
  const targets = selected ? indexTargetsFor(selected.cql_type) : [];

  const pickColumn = (name: string) => {
    const col = schema.columns.find((c) => c.name === name);
    const nextTarget = col ? indexTargetsFor(col.cql_type)[0]! : 'column';
    setColumn(name);
    setTarget(nextTarget);
    if (!nameEdited) setName(suggestedName(table, name, nextTarget));
  };
  const pickTarget = (next: CreateIndexTarget) => {
    setTarget(next);
    if (!nameEdited) setName(suggestedName(table, column, next));
  };

  const request = { column, target, kind, ...(name.trim() ? { name: name.trim() } : {}), ifNotExists };
  let preview = '';
  let invalid: string | null = null;
  try {
    preview = `${buildCreateIndexCql(schema, request, { saiSupported: sai, version })};`;
  } catch (err) {
    invalid = err instanceof Error ? err.message : String(err);
  }

  const mutation = useMutation({
    mutationFn: () => createIndex(keyspace, table, request),
    onSuccess: async (res) => {
      if (res.success) {
        // Table Info lists the new index (and marks its column) without a reload.
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['schema', keyspace, table] }),
          queryClient.invalidateQueries({ queryKey: ['schemaCql'] }),
        ]);
      }
      if (res.success && res.schemaAgreement) onClose();
      else setResult(res);
    },
    onError: (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
  });

  const canCreate = invalid === null && !capabilitiesQuery.isPending && !mutation.isPending && result === null;
  const create = () => {
    if (!canCreate) return;
    setError(null);
    mutation.mutate();
  };
  useEnterToConfirm(open, create);

  if (!open) return null;

  const indexedTargets = new Map((schema.indexes ?? []).map((i) => [`${i.column}:${i.targetType ?? 'column'}`, i.name]));
  const columnOptions: DropdownOption<string>[] = columns.map((c) => {
    const taken = indexTargetsFor(c.cql_type).filter((t) => indexedTargets.has(`${c.name}:${t}`));
    return {
      value: c.name,
      label: c.name,
      helperText: `${c.cql_type}${taken.length > 0 ? ' · already indexed' : ''}`,
    };
  });
  const kindOptions: DropdownOption<CreateIndexKind>[] = [
    {
      value: 'sai',
      label: 'SAI (storage-attached)',
      helperText: sai
        ? 'Efficient on any cardinality, range queries on numbers and dates'
        : `Needs Cassandra 5.0+ or DSE 6.8+${version ? `; this cluster runs ${version}` : ''}`,
    },
    { value: 'secondary', label: 'Secondary', helperText: 'The classic index, on every Cassandra version' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d243a]/40 dark:bg-black/60 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-index-title"
        className="max-h-full w-full max-w-lg overflow-y-auto rounded bg-white p-6 shadow-lg"
      >
        <div className="flex items-center justify-between">
          <h2 id="create-index-title" className="text-lg font-semibold text-slate-900">
            Create index{' '}
            <span className="font-mono text-base text-slate-500">
              on {keyspace}.{table}
            </span>
          </h2>
          <button
            type="button"
            onClick={() => setShowHelp((v) => !v)}
            aria-label="Show help"
            aria-expanded={showHelp}
            title="Help"
            className={`text-lg transition ${showHelp ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400 hover:text-blue-600'}`}
          >
            <FontAwesomeIcon icon={faCircleQuestion} />
          </button>
        </div>

        {showHelp && (
          <div className="mt-3 space-y-2 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 p-3 text-xs text-slate-700">
            <p>
              <strong>When an index helps</strong>: queries that filter on a column outside the primary key would
              otherwise need <code>ALLOW FILTERING</code> and read every partition. With an index, Cassandra finds
              the matching rows directly. It is most useful together with the partition key, or on columns whose
              values each match a modest share of the rows.
            </p>
            <p>
              <strong>What it costs</strong>: every write also updates the index, and the index takes disk space on
              each node. A query on the index alone (without the partition key) still asks every node. Avoid indexing
              columns that change very often.
            </p>
            <p>
              <strong>SAI</strong> (Cassandra 5.0+, DSE 6.8+) is the better choice where available: smaller, handles
              high-cardinality columns, range queries on numbers and dates, and several indexed columns in one query.
              <strong> Secondary</strong> indexes work on every version but suit low-cardinality columns best.
            </p>
            <p>
              <strong>Collections</strong>: index a map's values, keys or entries (key and value), a list's or set's
              values, or a frozen collection as a whole.
            </p>
            <p>
              <a href={DOCS_URL} target="_blank" rel="noreferrer" className="text-blue-700 dark:text-blue-300 underline">
                Indexing concepts
              </a>
            </p>
          </div>
        )}

        {result ? (
          <div className="mt-4 space-y-2 text-sm">
            {result.success ? (
              <>
                <p className="text-green-700 dark:text-green-300">The index was created.</p>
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
          <div className="mt-4 space-y-4">
            {columns.length === 0 ? (
              <p className="text-sm text-slate-500">This table has no column that can be indexed.</p>
            ) : (
              <>
                <div>
                  <label className="mb-1 block text-sm font-medium text-slate-700">Column</label>
                  <OptionDropdown
                    label="Column"
                    value={column}
                    options={columnOptions}
                    searchable
                    onChange={pickColumn}
                    buttonClassName="w-full px-3 py-2"
                    listClassName="w-auto"
                  />
                </div>
                {targets.length > 1 && (
                  <div>
                    <label className="mb-1 block text-sm font-medium text-slate-700">Index the map's</label>
                    <OptionDropdown
                      label="Target"
                      value={target}
                      options={targets.map((t) => ({ value: t, ...TARGET_LABEL[t] }))}
                      onChange={pickTarget}
                      buttonClassName="w-full px-3 py-2"
                      listClassName="w-auto"
                    />
                  </div>
                )}
                {targets.length === 1 && target !== 'column' && (
                  <p className="text-xs text-slate-500">
                    Indexes the {target === 'full' ? 'whole frozen value' : 'values'} of the {selected?.cql_type}.
                  </p>
                )}
                <div>
                  <label className="mb-1 block text-sm font-medium text-slate-700">Kind</label>
                  <OptionDropdown
                    label="Kind"
                    value={kind}
                    options={sai ? kindOptions : [...kindOptions].reverse()}
                    onChange={setKind}
                    disabled={capabilitiesQuery.isPending}
                    buttonClassName="w-full px-3 py-2"
                    listClassName="w-auto"
                  />
                  {!sai && !capabilitiesQuery.isPending && (
                    <p className="mt-1 text-xs text-slate-500">
                      SAI needs Cassandra 5.0+ or DSE 6.8+{version ? `; this cluster runs ${version}` : ''}.
                    </p>
                  )}
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="create-index-name">
                    Name
                  </label>
                  <input
                    id="create-index-name"
                    className={inputClass}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setNameEdited(true);
                    }}
                    placeholder="Cassandra picks <table>_<column>_idx"
                  />
                </div>
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input type="checkbox" checked={ifNotExists} onChange={(e) => setIfNotExists(e.target.checked)} />
                  IF NOT EXISTS
                </label>
              </>
            )}

            <div>
              <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">CQL preview</h3>
              {invalid ? (
                <p className="rounded border border-amber-200 dark:border-amber-900 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
                  {invalid}
                </p>
              ) : (
                <pre className="overflow-x-auto rounded border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800">
                  {preview}
                </pre>
              )}
            </div>
          </div>
        )}

        {error && (
          <div className="mt-3 rounded border border-red-200 dark:border-red-900 bg-red-50 px-3 py-2 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
          >
            {result ? 'Close' : 'Cancel'}
          </button>
          {!result && (
            <button
              type="button"
              onClick={create}
              disabled={!canCreate}
              className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-400"
            >
              {mutation.isPending ? 'Creating…' : 'Create'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
