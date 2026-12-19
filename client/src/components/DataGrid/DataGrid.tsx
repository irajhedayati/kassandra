/**
 * Paginated data grid for a Cassandra table.
 *
 * Features (matches lane-C contract):
 *   - Page-size selector [10, 25, 50] driving fetchSize.
 *   - Cassandra forward-only paging: Next page → push current paging state
 *     onto a stack; Reset → clear the stack and re-fetch from page 1.
 *   - Filters: equality on any column, submitted on Enter; map columns get
 *     extra operators (map[key] = value, CONTAINS, CONTAINS KEY).
 *   - Row click → RowDetail drawer with Edit / Delete.
 *   - Map columns marked `display_type === 'JSON'` (per Lane F metadata)
 *     render as a formatted <pre> block in the cell.
 *   - Hidden columns (per Lane F metadata) are excluded from the grid.
 *   - TTL / write time toggle (remembered per table): refetches the current
 *     page with `withTtlWritetime`, shows them under each eligible cell and in
 *     the row details, and adds `<column>.ttl` / `<column>.writetime` to Copy.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { flexRender } from '@tanstack/react-table';
import {
  useLegacyTable,
  getCoreRowModel,
  type LegacyColumnDef,
} from '@tanstack/react-table/legacy';
import type {
  ColumnInfo,
  ColumnMetadata,
  CqlValue,
  FilterCondition,
  FilterOperator,
  MapSchemaEntry,
  CellMeta,
  CqlTypeNode,
  QueryResult,
  Row,
  RowMeta,
} from '@kassandra/shared';
import { isSystemKeyspace, parseCqlType, rootCqlType, supportsTtlWritetime, withMetaColumns } from '@kassandra/shared';
import { unindexedFilters, type UnindexedFilter } from '../../utils/allowFiltering.js';
import { useFilterHintDismissed } from '../../state/filterHint.js';
import { useConnectionStatus } from '../../state/connection.js';
import { AllowFilteringNote } from './AllowFilteringNote.js';
import { CreateIndexDialog } from '../Dialogs/CreateIndexDialog.js';
import { containsStructured, formatStructuredValue } from '../../utils/format.js';
import { useUdtTypes } from '../../state/udtTypes.js';
import { readRows } from '../../api/data.js';
import { getSchema } from '../../api/schema.js';
import { getMetadata } from '../../api/metadata.js';
import { ApiError } from '../../api/client.js';
import { PaginationBar } from './PaginationBar.js';
import { RowDetail } from './RowDetail.js';
import { CopyBar } from '../CopyBar.js';
import { ExportMenu } from '../ExportMenu.js';
import type { ExportTarget } from '../../api/export.js';
import { OptionDropdown } from '../OptionDropdown.js';
import { applyGridView, type SortState } from '../../utils/gridView.js';
import { buildFilterSelectCql } from '../../utils/cqlLiteral.js';
import { useCqlDraft } from '../../state/cqlDraft.js';
import { useTtlWritetime } from '../../state/ttlWritetime.js';
import {
  cellMetaTitle,
  formatTtl,
  formatWritetime,
  rowKeyOf,
} from '../../utils/cellMeta.js';

interface Props {
  keyspace: string;
  table: string;
}

const PAGE_SIZES = [10, 25, 50] as const;
const DEFAULT_PAGE_SIZE = 25;

interface FilterDraftEntry {
  operator: FilterOperator;
  mapKey?: string;
  value: string;
}

function defaultOperatorFor(col: ColumnInfo): FilterOperator {
  return rootCqlType(col.cql_type) === 'map' ? 'map_entry_eq' : 'eq';
}

export function DataGrid({ keyspace, table }: Props) {
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [pageStack, setPageStack] = useState<(string | null)[]>([null]);
  const [filterDraft, setFilterDraft] = useState<Record<string, FilterDraftEntry>>({});
  const [filters, setFilters] = useState<FilterCondition[]>([]);
  const pushQuery = useCqlDraft((s) => s.pushQuery);
  const [cqlSent, setCqlSent] = useState(false);
  const [selectedRow, setSelectedRow] = useState<Row | null>(null);
  // Client-side view over the loaded page only; not sent to the server.
  const [sort, setSort] = useState<SortState | null>(null);
  const [columnFilters, setColumnFilters] = useState<Record<string, string>>({});
  const [showMeta, setShowMeta] = useTtlWritetime(keyspace, table);
  const [hintDismissed, dismissHint] = useFilterHintDismissed(keyspace, table);
  const [indexFor, setIndexFor] = useState<UnindexedFilter | null>(null);
  const readOnly = !!useConnectionStatus().data?.readOnly;

  const currentPagingState = pageStack[pageStack.length - 1] ?? null;

  // Reset paging when ks/table/page-size/filters change.
  useEffect(() => {
    setPageStack([null]);
    setSelectedRow(null);
  }, [keyspace, table, pageSize, filters]);

  // Reset filter inputs when switching tables.
  useEffect(() => {
    setFilterDraft({});
    setFilters([]);
    setSort(null);
    setColumnFilters({});
  }, [keyspace, table]);

  const schemaQuery = useQuery({
    queryKey: ['schema', keyspace, table],
    queryFn: () => getSchema(keyspace, table),
  });

  const metadataQuery = useQuery({
    queryKey: ['metadata', keyspace, table],
    queryFn: () => getMetadata(keyspace, table),
  });

  // Each column's type tree, for showing UDTs and tuples (the keyspace's types load only when a column names a UDT).
  const { types: udtTypes } = useUdtTypes(schemaQuery.data);
  const nodes = useMemo(
    () => new Map((schemaQuery.data?.columns ?? []).map((c) => [c.name, parseCqlType(c.cql_type, udtTypes)])),
    [schemaQuery.data, udtTypes],
  );

  // Columns Cassandra keeps a TTL / write time for; without any, the toggle is off.
  const metaColumns = useMemo(
    () => new Set((schemaQuery.data?.columns ?? []).filter(supportsTtlWritetime).map((c) => c.name)),
    [schemaQuery.data],
  );
  const withMeta = showMeta && metaColumns.size > 0;

  // Toggling changes only the key, not the paging stack: the current page is refetched.
  const dataQuery = useQuery<QueryResult, Error>({
    queryKey: [
      'data',
      keyspace,
      table,
      pageSize,
      filters,
      currentPagingState ?? '__first__',
      withMeta ? 'meta' : 'plain',
    ],
    queryFn: async () => {
      const result = await readRows(keyspace, table, {
        pageSize,
        pagingState: currentPagingState,
        filters,
        ...(withMeta ? { withTtlWritetime: true } : {}),
      });
      // unwrap already throws on success=false; cast for the type system.
      return result as QueryResult;
    },
    enabled: schemaQuery.isSuccess,
  });

  const schema = schemaQuery.data;
  const metadata = metadataQuery.data ?? {};

  const visibleColumns = useMemo<ColumnInfo[]>(() => {
    if (!schema) return [];
    return schema.columns.filter((c) => !metadataQuery.data?.[c.name]?.hide);
  }, [schema, metadataQuery.data]);

  // Filterable columns: every column in the table, partition keys first,
  // then everything else, each group sorted by name. Filtering on regular
  // columns triggers ALLOW FILTERING server-side; acceptable here since
  // the user asked for it explicitly.
  const filterColumns = useMemo(() => {
    if (!schema) return [];
    const byName = (a: ColumnInfo, b: ColumnInfo) => a.name.localeCompare(b.name);
    const partition = schema.columns.filter((c) => c.kind === 'partition_key').slice().sort(byName);
    const rest = schema.columns.filter((c) => c.kind !== 'partition_key').slice().sort(byName);
    return [...partition, ...rest];
  }, [schema]);

  // Row (by primary key) -> its cells' TTL / write time, for the loaded page.
  const metaByRow = useMemo(() => {
    const out = new Map<string, RowMeta>();
    const data = dataQuery.data;
    if (!schema || !data?.meta) return out;
    data.rows.forEach((row, i) => {
      const meta = data.meta?.[i];
      if (meta) out.set(rowKeyOf(schema.columns, row), meta);
    });
    return out;
  }, [schema, dataQuery.data]);

  const metaOf = useCallback(
    (row: Row): RowMeta | undefined => (schema ? metaByRow.get(rowKeyOf(schema.columns, row)) : undefined),
    [schema, metaByRow],
  );

  const tableColumns = useMemo<LegacyColumnDef<Row>[]>(() => {
    return visibleColumns.map((col) => ({
      id: col.name,
      accessorKey: col.name,
      header: () => (
        <span title={`${col.name} : ${col.cql_type}`}>
          {col.name}
          <span className="ml-1 text-xs font-normal text-slate-400">
            {col.kind === 'partition_key'
              ? '(pk)'
              : col.kind === 'clustering'
                ? '(ck)'
                : ''}
          </span>
        </span>
      ),
      cell: ({ getValue, row }) => {
        const content = renderCell(col, getValue() as CqlValue, metadata[col.name], nodes.get(col.name));
        const cellMeta = withMeta ? metaOf(row.original)?.[col.name] : undefined;
        return cellMeta ? <CellWithMeta meta={cellMeta}>{content}</CellWithMeta> : content;
      },
    }));
  }, [visibleColumns, withMeta, metaOf, nodes]);

  const rows = dataQuery.data?.rows ?? [];

  const viewRows = useMemo(
    () => applyGridView(rows, columnFilters, sort),
    [rows, columnFilters, sort],
  );

  const copied = useMemo(() => {
    const columns = visibleColumns.map((c) => c.name);
    if (!withMeta) return { columns, rows: viewRows };
    return withMetaColumns(columns, viewRows, metaColumns, metaOf);
  }, [visibleColumns, viewRows, withMeta, metaColumns, metaOf]);

  // Export reads every page on the server: the applied filters and the shown
  // columns (plus TTL / write time when on), as Copy has them.
  const exportTarget = useMemo<ExportTarget>(
    () => ({
      kind: 'table',
      keyspace,
      table,
      request: {
        columns: visibleColumns.map((c) => c.name),
        filters,
        ...(withMeta ? { withTtlWritetime: true } : {}),
      },
    }),
    [keyspace, table, visibleColumns, filters, withMeta],
  );

  // none → asc → desc → none
  const toggleSort = (column: string) =>
    setSort((cur) =>
      cur?.column !== column
        ? { column, direction: 'asc' }
        : cur.direction === 'asc'
          ? { column, direction: 'desc' }
          : null,
    );

  const tableInstance = useLegacyTable({
    data: viewRows,
    columns: tableColumns,
    getCoreRowModel: getCoreRowModel(),
  });

  const onApplyFilters = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const next: FilterCondition[] = [];
    for (const [column, draft] of Object.entries(filterDraft)) {
      if (draft.value.trim() === '') continue;
      if (draft.operator === 'map_entry_eq' && (draft.mapKey ?? '').trim() === '') continue;
      next.push({
        column,
        operator: draft.operator,
        value: draft.value,
        ...(draft.operator === 'map_entry_eq' ? { mapKey: draft.mapKey } : {}),
      });
    }
    setFilters(next);
    setCqlSent(false);
  };

  const onClearFilters = () => {
    setFilterDraft({});
    setFilters([]);
    setCqlSent(false);
  };

  // Uses the applied filters (`filters`), not the unapplied edits in `filterDraft`.
  const onGenerateCql = () => {
    if (!schema) return;
    pushQuery(buildFilterSelectCql(schema.keyspace, schema.table_name, schema.columns, filters));
    setCqlSent(true);
  };

  const onNext = () => {
    const next = dataQuery.data?.pagingState ?? null;
    if (!next) return;
    setPageStack((s) => [...s, next]);
    setSelectedRow(null);
  };

  const onReset = () => {
    setPageStack([null]);
    setSelectedRow(null);
  };

  if (schemaQuery.isLoading) {
    return <div className="text-sm text-slate-500">Loading schema…</div>;
  }
  if (schemaQuery.isError) {
    return (
      <div className="rounded border border-red-300 dark:border-red-800 bg-red-50 p-3 text-sm text-red-700 dark:text-red-300">
        Failed to load schema: {(schemaQuery.error as Error).message}
      </div>
    );
  }
  if (!schema) {
    return <div className="text-sm text-slate-500">No schema available.</div>;
  }

  const errorMessage =
    dataQuery.error instanceof ApiError
      ? dataQuery.error.message
      : dataQuery.error
        ? (dataQuery.error as Error).message
        : null;

  return (
    <div className="flex flex-col gap-3">
      <header className="flex items-baseline justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            {keyspace}.{table}
          </h2>
          <p className="text-xs text-slate-500">
            {schema.columns.length} column{schema.columns.length === 1 ? '' : 's'}
            {filters.length > 0
              ? ` • ${filters.length} filter${filters.length === 1 ? '' : 's'} applied`
              : ''}
          </p>
        </div>
        <div className="flex items-center gap-4">
          <label
            className={`flex items-center gap-1.5 text-sm ${metaColumns.size > 0 ? 'text-slate-700' : 'text-slate-400'}`}
            title={
              metaColumns.size > 0
                ? 'Also load the write time and remaining TTL of each cell'
                : 'No column of this table has a TTL or write time (key columns, counters and non-frozen collections have none)'
            }
          >
            <input
              type="checkbox"
              checked={withMeta}
              disabled={metaColumns.size === 0}
              onChange={(e) => setShowMeta(e.target.checked)}
            />
            TTL / write time
          </label>
          <CopyBar columns={copied.columns} rows={copied.rows} />
          <ExportMenu
            target={exportTarget}
            disabled={visibleColumns.length === 0}
            note="Every page, with the applied filters and the shown columns. The sort and column filters in the grid header only apply to the page on screen."
          />
          <button
          type="button"
          onClick={() => {
            void schemaQuery.refetch();
            void metadataQuery.refetch();
            void dataQuery.refetch();
          }}
          disabled={dataQuery.isFetching}
          className="flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          title="Reload rows for the current page and filters"
        >
          <span className={dataQuery.isFetching ? 'inline-block animate-spin' : 'inline-block'}>⟳</span>
          Refresh
        </button>
        </div>
      </header>

      {filterColumns.length > 0 && (
        <form
          onSubmit={onApplyFilters}
          className="flex flex-wrap items-end gap-2 rounded border border-slate-200 bg-white p-3"
        >
          {filterColumns.map((col) => {
            const isMap = rootCqlType(col.cql_type) === 'map';
            const draft = filterDraft[col.name] ?? {
              operator: defaultOperatorFor(col),
              value: '',
            };
            const setDraft = (patch: Partial<FilterDraftEntry>) =>
              setFilterDraft((d) => ({
                ...d,
                [col.name]: { ...draft, ...patch },
              }));

            return (
              <div key={col.name} className="flex flex-col">
                <label className="text-xs text-slate-600" htmlFor={`filter-${col.name}`}>
                  {col.name}
                  {(col.kind === 'partition_key' || col.kind === 'clustering') && (
                    <span className="ml-1 text-slate-400">
                      {col.kind === 'partition_key' ? '(pk)' : '(ck)'}
                    </span>
                  )}
                </label>

                {isMap && (
                  <FilterOperatorDropdown
                    label={`${col.name} filter operator`}
                    value={draft.operator}
                    onChange={(op) => setDraft({ operator: op })}
                  />
                )}

                <div className="flex gap-1">
                  {isMap && draft.operator === 'map_entry_eq' && (
                    <MapKeyCombobox
                      value={draft.mapKey ?? ''}
                      onChange={(v) => setDraft({ mapKey: v })}
                      options={metadata[col.name]?.map_schema ?? []}
                    />
                  )}
                  <input
                    id={`filter-${col.name}`}
                    type="text"
                    value={draft.value}
                    onChange={(e) => setDraft({ value: e.target.value })}
                    placeholder={
                      isMap
                        ? draft.operator === 'contains_key'
                          ? 'key'
                          : draft.operator === 'map_entry_eq'
                            ? 'value'
                            : 'value it contains'
                        : `Filter by ${col.name}…`
                    }
                    className="rounded border border-slate-300 px-2 py-1 text-sm"
                  />
                </div>
              </div>
            );
          })}
          <div className="flex gap-2">
            <button
              type="submit"
              className="rounded border border-blue-600 bg-blue-600 px-3 py-1 text-sm text-white hover:bg-blue-700"
            >
              Apply
            </button>
            <button
              type="button"
              onClick={onGenerateCql}
              title="Send the CQL for the applied filters to the CQL editor"
              className="rounded border border-slate-300 bg-white px-3 py-1 text-sm text-slate-700 hover:bg-slate-100"
            >
              Generate CQL
            </button>
            <button
              type="button"
              onClick={onClearFilters}
              className="rounded border border-slate-300 bg-white px-3 py-1 text-sm text-slate-700 hover:bg-slate-100"
            >
              Clear
            </button>
          </div>
        </form>
      )}
      {!hintDismissed && (
        <AllowFilteringNote
          unindexed={unindexedFilters(schema, filters)}
          // Indexes can't be created on a view, in a system keyspace, or from a read-only profile.
          {...(!readOnly && !schema.view && !isSystemKeyspace(keyspace) ? { onCreateIndex: setIndexFor } : {})}
          onDismiss={dismissHint}
        />
      )}
      {indexFor && (
        <CreateIndexDialog
          open
          schema={schema}
          initialColumn={indexFor.column}
          initialTarget={indexFor.target}
          onClose={() => setIndexFor(null)}
        />
      )}
      {cqlSent && (
        <div className="rounded border border-blue-200 dark:border-blue-800 bg-blue-50 px-3 py-2 text-sm text-blue-700 dark:text-blue-300">
          {filters.length > 0 ? 'The CQL for the applied filters' : 'A SELECT for the whole table'} was sent to the CQL editor
          below; review and execute it there.
        </div>
      )}

      <div className="overflow-hidden rounded border border-slate-200 bg-white">
        <div className="overflow-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-100 text-left text-xs uppercase text-slate-600">
              {tableInstance.getHeaderGroups().map((hg) => (
                <tr key={hg.id}>
                  {hg.headers.map((h) => (
                    <th
                      key={h.id}
                      aria-sort={
                        sort?.column === h.column.id
                          ? sort.direction === 'asc'
                            ? 'ascending'
                            : 'descending'
                          : 'none'
                      }
                      className="whitespace-nowrap border-b border-slate-200 px-3 py-2 font-medium"
                    >
                      <button
                        type="button"
                        onClick={() => toggleSort(h.column.id)}
                        title="Sort the rows loaded on this page"
                        className="flex items-center gap-1 uppercase hover:text-slate-900"
                      >
                        {h.isPlaceholder
                          ? null
                          : flexRender(h.column.columnDef.header, h.getContext())}
                        <span className={sort?.column === h.column.id ? 'text-blue-600 dark:text-blue-400' : 'text-slate-300'}>
                          {sort?.column === h.column.id ? (sort.direction === 'asc' ? '▲' : '▼') : '↕'}
                        </span>
                      </button>
                    </th>
                  ))}
                </tr>
              ))}
              <tr className="bg-white normal-case">
                {visibleColumns.map((col) => (
                  <th key={col.name} className="border-b border-slate-200 px-2 py-1 font-normal">
                    <input
                      type="text"
                      aria-label={`Filter loaded rows by ${col.name}`}
                      placeholder="filter…"
                      value={columnFilters[col.name] ?? ''}
                      onChange={(e) =>
                        setColumnFilters((f) => ({ ...f, [col.name]: e.target.value }))
                      }
                      className="w-full min-w-20 rounded border border-slate-200 px-1.5 py-0.5 text-xs font-normal normal-case text-slate-800"
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {dataQuery.isLoading || dataQuery.isFetching ? (
                <tr>
                  <td
                    colSpan={Math.max(visibleColumns.length, 1)}
                    className="px-3 py-6 text-center text-slate-500"
                  >
                    Loading…
                  </td>
                </tr>
              ) : errorMessage ? (
                <tr>
                  <td
                    colSpan={Math.max(visibleColumns.length, 1)}
                    className="px-3 py-6 text-center text-red-700 dark:text-red-300"
                  >
                    {errorMessage}
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={Math.max(visibleColumns.length, 1)}
                    className="px-3 py-6 text-center text-slate-500"
                  >
                    No rows.
                  </td>
                </tr>
              ) : viewRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={Math.max(visibleColumns.length, 1)}
                    className="px-3 py-6 text-center text-slate-500"
                  >
                    No loaded rows match the column filters.
                  </td>
                </tr>
              ) : (
                tableInstance.getRowModel().rows.map((tr) => (
                  <tr
                    key={tr.id}
                    onClick={() => setSelectedRow(tr.original)}
                    className="cursor-pointer border-b border-slate-100 hover:bg-blue-50"
                  >
                    {tr.getVisibleCells().map((cell) => (
                      <td
                        key={cell.id}
                        className="max-w-md truncate px-3 py-2 align-top text-slate-800"
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <PaginationBar
          pageSize={pageSize}
          pageSizes={PAGE_SIZES}
          onPageSizeChange={setPageSize}
          hasMorePages={!!dataQuery.data?.hasMorePages}
          canReset={pageStack.length > 1}
          onNext={onNext}
          onReset={onReset}
          loading={dataQuery.isFetching}
          rowCount={viewRows.length}
          loadedCount={rows.length}
        />
      </div>

      <RowDetail
        open={selectedRow !== null}
        keyspace={keyspace}
        table={table}
        schema={schema}
        row={selectedRow}
        metadata={metadata}
        cellMeta={withMeta ? (selectedRow ? metaOf(selectedRow) : undefined) ?? null : undefined}
        onClose={() => setSelectedRow(null)}
      />
    </div>
  );
}

/**
 * Map filter operator choices, each with a Flowbite-style helper-text row
 * (bold label + description) describing what the operator matches.
 */
const MAP_FILTER_OPERATORS: { value: FilterOperator; label: string; helperText: string }[] = [
  { value: 'map_entry_eq', label: 'Key = value', helperText: "Match a specific key's value" },
  { value: 'contains_key', label: 'Contains key', helperText: 'Map includes this key, any value' },
  { value: 'contains', label: 'Contains value', helperText: 'Map includes this value, any key' },
];

function FilterOperatorDropdown({
  label,
  value,
  onChange,
}: {
  label: string;
  value: FilterOperator;
  onChange: (op: FilterOperator) => void;
}) {
  return (
    <div className="mb-1">
      <OptionDropdown
        label={label}
        value={value}
        options={MAP_FILTER_OPERATORS}
        onChange={onChange}
      />
    </div>
  );
}

/**
 * Free-text input for a map key, with a wide dropdown (independent of the
 * input's own width) suggesting keys from the column's map schema. Users
 * can still type any key, including ones not in the suggested list.
 */
function MapKeyCombobox({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (v: string) => void;
  options: MapSchemaEntry[];
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocMouseDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [open]);

  const needle = value.trim().toLowerCase();
  const filtered = needle
    ? options.filter(
        (o) => o.key.toLowerCase().includes(needle) || o.label.toLowerCase().includes(needle),
      )
    : options;

  return (
    <div ref={containerRef} className="relative">
      <input
        type="text"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        placeholder="key"
        className="w-24 rounded border border-slate-300 px-2 py-1 text-sm"
      />
      {open && filtered.length > 0 && (
        <ul className="absolute left-0 top-full z-10 mt-1 max-h-60 w-64 overflow-auto rounded border border-slate-300 bg-white text-sm shadow-lg">
          {filtered.map((o) => (
            <li
              key={o.key}
              onClick={() => {
                onChange(o.key);
                setOpen(false);
              }}
              className="cursor-pointer px-2 py-1 hover:bg-blue-50"
            >
              {o.label}
              {o.label !== o.key && <span className="ml-1 text-xs text-slate-400">({o.key})</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A cell's value with its write time and TTL in a muted second line; the exact values on hover. */
function CellWithMeta({ meta, children }: { meta: CellMeta; children: ReactNode }) {
  return (
    <>
      <div className="truncate">{children}</div>
      {meta.writetime !== null && (
        <div className="truncate text-xs text-slate-400" title={cellMetaTitle(meta)}>
          {formatWritetime(meta.writetime)} · TTL {formatTtl(meta.ttl)}
        </div>
      )}
    </>
  );
}

function renderCell(
  col: ColumnInfo,
  value: CqlValue,
  metadata: ColumnMetadata | undefined,
  node: CqlTypeNode | undefined,
): ReactNode {
  if (value === null || value === undefined) {
    return <span className="text-slate-400">null</span>;
  }
  // UDTs and tuples (also inside collections), as cqlsh shows them.
  if (node && containsStructured(node)) return formatStructuredValue(node, value);
  const root = rootCqlType(col.cql_type);
  const isMap = root === 'map';
  const displayJson = metadata?.display_type === 'JSON';

  if (isMap && displayJson) {
    return (
      <pre className="m-0 whitespace-pre-wrap break-words text-xs text-slate-700">
        {safeStringify(value)}
      </pre>
    );
  }

  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);

  return safeStringify(value);
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
