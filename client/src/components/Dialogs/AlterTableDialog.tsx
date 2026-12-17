/**
 * Alter a table (CQL ALTER TABLE), opened from Table Info: add columns
 * (regular or static, any type the create dialog offers), drop columns,
 * rename primary key columns, and change the table options, which start at
 * their current values (only the ones edited are changed).
 *
 * The preview has one statement per change, from the same builder the server
 * runs (`planAlterTable`), so a change that can't be made is explained there
 * and Apply stays disabled. Apply runs the statements in order and reports
 * each one (applied, failed, skipped after a failure), and whether the nodes
 * agreed on the new schema; the table's schema, metadata, CQL and the sidebar
 * lists are then refreshed. The "?" button toggles an inline guide.
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faCircleQuestion, faPlus, faTrash } from '@fortawesome/free-solid-svg-icons';
import { planAlterTable } from '@kassandra/shared';
import type {
  AlterTableChange,
  ColumnInfo,
  CompactionStrategy,
  CompressionAlgorithm,
  SchemaChangeResult,
  TableOptionChanges,
  TableSchema,
} from '@kassandra/shared';
import { alterTable } from '../../api/schema.js';
import { OptionDropdown, type DropdownOption } from '../OptionDropdown.js';
import { useEnterToConfirm } from '../../utils/useEnterToConfirm.js';
import {
  COMPACTION_OPTIONS,
  COMPRESSION_OPTIONS,
  ELEM_OPTIONS,
  NO_OPTION,
  TYPE_OPTIONS,
  columnType,
  inputClass,
  isCollectionBase,
  type ColumnTypeFields,
} from './tableForm.js';

interface Props {
  open: boolean;
  /** The table as Table Info loaded it, with its indexes, views and current options. */
  schema: TableSchema;
  onClose: () => void;
}

interface AddRow extends ColumnTypeFields {
  name: string;
  isStatic: boolean;
}

const DOCS_URL = 'https://cassandra.apache.org/doc/latest/cassandra/developing/cql/ddl.html#alter-table-statement';

const newAddRow = (): AddRow => ({ name: '', isStatic: false, base: 'text', elem: 'text', value: 'text', frozen: false });

const ADD_KIND_OPTIONS: DropdownOption<'regular' | 'static'>[] = [
  { value: 'regular', label: 'Regular', helperText: 'Ordinary data column' },
  { value: 'static', label: 'Static', helperText: 'One value shared by the whole partition' },
];

const CACHE_KEYS_OPTIONS: DropdownOption<string>[] = [
  { value: 'ALL', label: 'ALL', helperText: 'Cache the partition keys' },
  { value: 'NONE', label: 'NONE', helperText: 'No key cache' },
];

/** The create dialog's choices without its "Default", plus the current value if it is another one. */
function choicesWith(options: DropdownOption<string>[], current: string | null): DropdownOption<string>[] {
  const known = options.filter((o) => o.value !== NO_OPTION);
  if (current === null) return [{ value: NO_OPTION, label: 'Unknown', helperText: 'Kept as it is' }, ...known];
  if (known.some((o) => o.value === current)) return known;
  return [{ value: current, label: current, helperText: 'Current' }, ...known];
}

const KIND_LABEL: Record<ColumnInfo['kind'], string> = {
  partition_key: 'Partition key',
  clustering: 'Clustering',
  regular: 'Regular',
  static: 'Static',
};

/** What a change does, for the preview. */
function describeChange(change: AlterTableChange): string {
  switch (change.kind) {
    case 'add_column':
      return `Add ${change.name || '(unnamed)'}`;
    case 'drop_column':
      return `Drop ${change.name}`;
    case 'rename_column':
      return `Rename ${change.from} to ${change.to}`;
    case 'options':
      return 'Change options';
  }
}

export function AlterTableDialog({ open, schema, onClose }: Props) {
  const queryClient = useQueryClient();
  const { keyspace, table_name: table } = schema;
  const current = schema.options;
  const initial = {
    comment: current?.comment ?? '',
    ttl: String(current?.defaultTimeToLive ?? 0),
    gcGrace: String(current?.gcGraceSeconds ?? 864000),
    compaction: current?.compaction ?? NO_OPTION,
    compression: current?.compression ?? NO_OPTION,
    cacheKeys: (current?.caching?.keys ?? 'ALL') as string,
    cacheRows: String(current?.caching?.rowsPerPartition ?? 'NONE'),
  };

  const [renames, setRenames] = useState<Record<string, string>>({});
  const [drops, setDrops] = useState<Set<string>>(new Set());
  const [adds, setAdds] = useState<AddRow[]>([]);
  const [options, setOptions] = useState(initial);
  const [showHelp, setShowHelp] = useState(false);
  const [result, setResult] = useState<SchemaChangeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const optionChanges: TableOptionChanges = {};
  if (options.comment !== initial.comment) optionChanges.comment = options.comment;
  if (options.ttl !== initial.ttl) optionChanges.defaultTimeToLive = options.ttl.trim() === '' ? NaN : Number(options.ttl);
  if (options.gcGrace !== initial.gcGrace) {
    optionChanges.gcGraceSeconds = options.gcGrace.trim() === '' ? NaN : Number(options.gcGrace);
  }
  if (options.compaction !== initial.compaction) optionChanges.compaction = options.compaction as CompactionStrategy;
  if (options.compression !== initial.compression) {
    optionChanges.compression = options.compression as CompressionAlgorithm;
  }
  if (options.cacheKeys !== initial.cacheKeys || options.cacheRows !== initial.cacheRows) {
    const rows = options.cacheRows.trim().toUpperCase();
    optionChanges.caching = {
      keys: options.cacheKeys as 'ALL' | 'NONE',
      rowsPerPartition: rows === 'ALL' || rows === 'NONE' ? rows : Number(rows === '' ? NaN : rows),
    };
  }

  const changes: AlterTableChange[] = [
    ...adds.map(
      (r): AlterTableChange => ({
        kind: 'add_column',
        name: r.name.trim(),
        type: columnType(r),
        ...(r.isStatic ? { static: true } : {}),
      }),
    ),
    ...[...drops].map((name): AlterTableChange => ({ kind: 'drop_column', name })),
    ...Object.entries(renames)
      .filter(([from, to]) => to.trim() !== '' && to.trim() !== from)
      .map(([from, to]): AlterTableChange => ({ kind: 'rename_column', from, to: to.trim() })),
    ...(Object.keys(optionChanges).length > 0 ? [{ kind: 'options', options: optionChanges } as AlterTableChange] : []),
  ];
  const steps = planAlterTable(schema, changes);
  const invalid = steps.some((s) => 'error' in s);

  const mutation = useMutation({
    mutationFn: () => alterTable(keyspace, table, changes),
    onSuccess: async (res) => {
      setResult(res);
      // The table's columns, options and CQL changed; renamed and dropped columns took their metadata along.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['schema', keyspace, table] }),
        queryClient.invalidateQueries({ queryKey: ['schema', 'tables', keyspace] }),
        queryClient.invalidateQueries({ queryKey: ['schema', 'objects', keyspace] }),
        queryClient.invalidateQueries({ queryKey: ['metadata', keyspace, table] }),
        queryClient.invalidateQueries({ queryKey: ['schemaCql'] }),
      ]);
    },
    onError: (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
  });

  const canApply = changes.length > 0 && !invalid && !mutation.isPending && result === null;
  const apply = () => {
    if (!canApply) return;
    setError(null);
    mutation.mutate();
  };

  function handleClose() {
    setRenames({});
    setDrops(new Set());
    setAdds([]);
    setOptions(initial);
    setShowHelp(false);
    setResult(null);
    setError(null);
    mutation.reset();
    onClose();
  }

  const updateAdd = (i: number, patch: Partial<AddRow>) =>
    setAdds((rows) => rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const toggleDrop = (name: string, drop: boolean) =>
    setDrops((set) => {
      const next = new Set(set);
      if (drop) next.add(name);
      else next.delete(name);
      return next;
    });

  useEnterToConfirm(open, apply);

  if (!open) return null;

  const indexed = new Set((schema.indexes ?? []).map((i) => i.column));
  const setOption = (patch: Partial<typeof options>) => setOptions((o) => ({ ...o, ...patch }));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d243a]/40 dark:bg-black/60 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="alter-table-title"
        className="max-h-full w-full max-w-3xl overflow-y-auto rounded bg-white p-6 shadow-lg"
      >
        <div className="flex items-center justify-between">
          <h2 id="alter-table-title" className="text-lg font-semibold text-slate-900">
            Alter table{' '}
            <span className="font-mono text-base text-slate-500">
              {keyspace}.{table}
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
              <strong>Add</strong> regular or static columns (static ones need a table with clustering columns).
              A column's type can't be changed later, and counter columns only go into a table of counters.
              Key columns can't be added: the primary key is fixed when the table is created.
            </p>
            <p>
              <strong>Drop</strong> removes a column and its data. Key columns can't be dropped, an indexed column
              needs its index dropped first, and a table with materialized views keeps all its columns.
            </p>
            <p>
              <strong>Rename</strong> only works for primary key columns. Their column metadata (display types,
              hidden columns) follows the new name.
            </p>
            <p>
              <strong>Options</strong> start at their current values; only the ones you change are altered.
            </p>
            <p>
              Each change is one statement, run in the order of the preview. If Cassandra refuses one, the ones
              after it are skipped. The preview explains any change that can't be made.
            </p>
            <p>
              <a href={DOCS_URL} target="_blank" rel="noreferrer" className="text-blue-700 dark:text-blue-300 underline">
                ALTER TABLE reference
              </a>
            </p>
          </div>
        )}

        {result ? (
          <Report result={result} />
        ) : (
          <div className="mt-4 space-y-4">
            <section aria-label="Columns">
              <h3 className="mb-1 text-sm font-medium text-slate-700">Columns</h3>
              <div className="overflow-x-auto rounded border border-slate-200">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-left text-xs uppercase text-slate-600">
                    <tr>
                      <th className="px-3 py-1.5 font-semibold">Name</th>
                      <th className="px-3 py-1.5 font-semibold">Type</th>
                      <th className="px-3 py-1.5 font-semibold">Kind</th>
                      <th className="px-3 py-1.5 font-semibold">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {schema.columns.map((c) => {
                      const key = c.kind === 'partition_key' || c.kind === 'clustering';
                      const dropped = drops.has(c.name);
                      return (
                        <tr key={c.name} className={`border-t border-slate-200 ${dropped ? 'text-slate-400 line-through' : ''}`}>
                          <td className="px-3 py-1.5 font-mono">
                            {c.name}
                            {indexed.has(c.name) && <span className="ml-2 text-xs text-slate-500 no-underline">indexed</span>}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-xs">{c.cql_type}</td>
                          <td className="px-3 py-1.5 text-xs">{KIND_LABEL[c.kind]}</td>
                          <td className="px-3 py-1.5">
                            {key ? (
                              <input
                                aria-label={`New name for ${c.name}`}
                                placeholder="rename to…"
                                className={`${inputClass} py-1`}
                                value={renames[c.name] ?? ''}
                                onChange={(e) => setRenames((r) => ({ ...r, [c.name]: e.target.value }))}
                              />
                            ) : (
                              <label className="flex items-center gap-1.5 text-xs text-slate-600 no-underline">
                                <input
                                  type="checkbox"
                                  aria-label={`Drop ${c.name}`}
                                  checked={dropped}
                                  onChange={(e) => toggleDrop(c.name, e.target.checked)}
                                />
                                Drop
                              </label>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            <section aria-label="Add columns">
              <h3 className="mb-1 text-sm font-medium text-slate-700">Add columns</h3>
              <div className="space-y-2">
                {adds.map((r, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2" aria-label={`New column ${i + 1}`} role="group">
                    <input
                      className={`${inputClass} min-w-0 flex-1 basis-32 py-1`}
                      placeholder="column name"
                      aria-label="New column name"
                      value={r.name}
                      onChange={(e) => updateAdd(i, { name: e.target.value })}
                    />
                    <OptionDropdown
                      label="New column kind"
                      value={r.isStatic ? 'static' : 'regular'}
                      options={ADD_KIND_OPTIONS}
                      onChange={(kind) => updateAdd(i, { isStatic: kind === 'static' })}
                      buttonClassName="w-28"
                    />
                    <OptionDropdown
                      label="New column type"
                      value={r.base}
                      options={TYPE_OPTIONS}
                      searchable
                      onChange={(base) => updateAdd(i, { base })}
                      buttonClassName="w-28"
                    />
                    {isCollectionBase(r.base) && (
                      <>
                        <OptionDropdown
                          label={r.base === 'map' ? 'Map key type' : 'Element type'}
                          value={r.elem}
                          options={ELEM_OPTIONS}
                          onChange={(elem) => updateAdd(i, { elem })}
                          buttonClassName="w-28"
                        />
                        {r.base === 'map' && (
                          <OptionDropdown
                            label="Map value type"
                            value={r.value}
                            options={ELEM_OPTIONS}
                            onChange={(value) => updateAdd(i, { value })}
                            buttonClassName="w-28"
                          />
                        )}
                        <label className="flex items-center gap-1 text-xs text-slate-600">
                          <input
                            type="checkbox"
                            checked={r.frozen}
                            onChange={(e) => updateAdd(i, { frozen: e.target.checked })}
                          />
                          frozen
                        </label>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setAdds((rows) => rows.filter((_, idx) => idx !== i))}
                      aria-label="Remove new column"
                      className="text-slate-400 hover:text-red-600"
                    >
                      <FontAwesomeIcon icon={faTrash} />
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setAdds((rows) => [...rows, newAddRow()])}
                className="mt-2 flex items-center gap-1.5 text-xs text-blue-600 dark:text-blue-400 hover:underline"
              >
                <FontAwesomeIcon icon={faPlus} /> Add column
              </button>
            </section>

            <details className="rounded border border-slate-200 px-3 py-2">
              <summary className="cursor-pointer select-none text-sm font-medium text-slate-700">Table options</summary>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="mb-1 block text-xs text-slate-600" htmlFor="alter-comment">Comment</label>
                  <input
                    id="alter-comment"
                    className={inputClass}
                    value={options.comment}
                    onChange={(e) => setOption({ comment: e.target.value })}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600" htmlFor="alter-ttl">Default TTL (seconds)</label>
                  <input
                    id="alter-ttl"
                    type="number"
                    min={0}
                    className={inputClass}
                    value={options.ttl}
                    onChange={(e) => setOption({ ttl: e.target.value })}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600" htmlFor="alter-gc">GC grace (seconds)</label>
                  <input
                    id="alter-gc"
                    type="number"
                    min={0}
                    className={inputClass}
                    value={options.gcGrace}
                    onChange={(e) => setOption({ gcGrace: e.target.value })}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Compaction</label>
                  <OptionDropdown
                    label="Compaction"
                    value={options.compaction}
                    options={choicesWith(COMPACTION_OPTIONS, current?.compaction ?? null)}
                    onChange={(compaction) => setOption({ compaction })}
                    buttonClassName="w-full px-3 py-2"
                    listClassName="w-auto"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Compression</label>
                  <OptionDropdown
                    label="Compression"
                    value={options.compression}
                    options={choicesWith(COMPRESSION_OPTIONS, current?.compression ?? null)}
                    onChange={(compression) => setOption({ compression })}
                    buttonClassName="w-full px-3 py-2"
                    listClassName="w-auto"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600">Key cache</label>
                  <OptionDropdown
                    label="Key cache"
                    value={options.cacheKeys}
                    options={CACHE_KEYS_OPTIONS}
                    onChange={(cacheKeys) => setOption({ cacheKeys })}
                    buttonClassName="w-full px-3 py-2"
                    listClassName="w-auto"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-600" htmlFor="alter-cache-rows">
                    Cached rows per partition (ALL, NONE or a number)
                  </label>
                  <input
                    id="alter-cache-rows"
                    className={inputClass}
                    value={options.cacheRows}
                    onChange={(e) => setOption({ cacheRows: e.target.value })}
                  />
                </div>
              </div>
            </details>

            <section aria-label="CQL preview">
              <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">CQL preview</h3>
              {steps.length === 0 ? (
                <p className="text-sm text-slate-500">No changes yet.</p>
              ) : (
                <ol className="space-y-1.5">
                  {steps.map((step, i) =>
                    'error' in step ? (
                      <li
                        key={i}
                        className="rounded border border-amber-200 dark:border-amber-900 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
                      >
                        <span className="font-medium">{describeChange(step.change)}:</span> {step.error}
                      </li>
                    ) : (
                      <li key={i}>
                        <pre className="overflow-x-auto rounded border border-slate-200 bg-slate-50 p-2 font-mono text-xs text-slate-800">
                          {step.cql};
                        </pre>
                      </li>
                    ),
                  )}
                </ol>
              )}
            </section>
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
            onClick={handleClose}
            className="rounded border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
          >
            {result ? 'Close' : 'Cancel'}
          </button>
          {!result && (
            <button
              type="button"
              onClick={apply}
              disabled={!canApply}
              title={invalid ? 'Fix the changes the preview explains first' : undefined}
              className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-400"
            >
              {mutation.isPending ? 'Applying…' : 'Apply'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const STATUS_STYLE: Record<'applied' | 'failed' | 'skipped', string> = {
  applied: 'border-green-200 dark:border-green-900 bg-green-50 text-green-800 dark:text-green-200',
  failed: 'border-red-300 dark:border-red-800 bg-red-50 text-red-800 dark:text-red-200',
  skipped: 'border-slate-200 bg-slate-100 text-slate-500',
};

const STATUS_LABEL = { applied: 'Applied', failed: 'Failed', skipped: 'Skipped (an earlier statement failed)' };

/** What Apply did: one line per statement, like the CQL editor's execution report. */
function Report({ result }: { result: SchemaChangeResult }) {
  return (
    <section aria-label="Result" className="mt-4 space-y-2">
      <ul className="space-y-1" data-testid="alter-report">
        {result.statements.map((s, i) => (
          <li key={i} data-status={s.status} className={`rounded border px-3 py-1.5 text-sm ${STATUS_STYLE[s.status]}`}>
            <div className="font-mono text-xs">{s.cql};</div>
            <div className="text-xs">{s.status === 'failed' ? s.error : STATUS_LABEL[s.status]}</div>
          </li>
        ))}
      </ul>
      {result.success && !result.schemaAgreement && result.message && (
        <p className="rounded border border-amber-200 dark:border-amber-900 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
          {result.message}
        </p>
      )}
      {result.success && result.schemaAgreement && (
        <p className="text-sm text-green-700 dark:text-green-300">The table was altered.</p>
      )}
    </section>
  );
}
