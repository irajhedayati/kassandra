/**
 * The schema objects besides keyspaces and tables: materialized views,
 * user-defined types, secondary indexes, functions and aggregates, read from
 * system_schema.views / .types / .indexes / .functions / .aggregates.
 *
 * Each object comes with its CREATE statement (`cql`), laid out like `cqlsh
 * DESCRIBE`. The `to*Info` and `renderCreate*` functions take the rows as the
 * driver returns them (lists as arrays, maps as Map or plain objects), so they
 * are unit-tested from fixtures; the `get*` functions run the queries.
 *
 * Types can use other types (`frozen<address>` in a field of `customer`);
 * `sortTypesByDependency` orders them so that every type comes after the ones
 * it uses, as a script recreating them must.
 */
import type { Client as CassandraClient } from 'cassandra-driver';
import type {
  AggregateInfo,
  ColumnInfo,
  FunctionInfo,
  IndexImplementation,
  IndexInfo,
  IndexTargetType,
  KeyspaceObjects,
  TableCaching,
  TableOptions,
  UserTypeInfo,
  ViewInfo,
} from '@kassandra/shared';
import {
  cqlIdentifier,
  cqlLiteral,
  entriesOf,
  optionClauses,
  qualifiedName,
  quoteString,
  unquoteIdentifier,
} from './cqlText.js';
import { getTableSchema } from './schema.js';

/** By code point, as Cassandra orders names (not by locale). */
const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const text = (value: unknown): string => (typeof value === 'string' ? value : value == null ? '' : String(value));
const textOrNull = (value: unknown): string | null => (value == null || value === '' ? null : String(value));
const textList = (value: unknown): string[] => (Array.isArray(value) ? value.map((v) => text(v)) : []);

// ---------------------------------------------------------------------------
// Indexes

/** A row of system_schema.indexes. */
export interface IndexRow {
  table_name?: string;
  index_name: string;
  kind: string;
  options: unknown;
}

/** Which implementation a CUSTOM index's class is (the class name or its `USING 'sai'` alias). */
function implementationOf(kind: string, className: string | null): IndexImplementation {
  if (kind.toUpperCase() !== 'CUSTOM') return 'secondary';
  const short = (className ?? '').split('.').pop()!.toLowerCase();
  if (short === 'storageattachedindex' || short === 'sai') return 'sai';
  if (short === 'sasiindex' || short === 'sasi') return 'sasi';
  return 'custom';
}

export function renderCreateIndex(keyspace: string, table: string, row: IndexRow): string {
  const options = new Map(entriesOf(row.options) ?? []);
  // Stored already in CQL form: `v`, `"Name"`, `keys(m)`, `entries(m)`, `full(f)`.
  const target = String(options.get('target') ?? '');
  const on = `${cqlIdentifier(row.index_name)} ON ${qualifiedName(keyspace, table)} (${target})`;
  if (row.kind.toUpperCase() !== 'CUSTOM') return `CREATE INDEX ${on};`;
  const className = options.get('class_name');
  const rest = [...options.entries()].filter(([k]) => k !== 'target' && k !== 'class_name');
  return (
    `CREATE CUSTOM INDEX ${on}` +
    (className === undefined ? '' : ` USING ${cqlLiteral(className)}`) +
    (rest.length > 0 ? ` WITH OPTIONS = ${cqlLiteral(new Map(rest))}` : '') +
    ';'
  );
}

export function toIndexInfo(keyspace: string, table: string, row: IndexRow): IndexInfo {
  const options = new Map((entriesOf(row.options) ?? []).map(([k, v]) => [k, text(v)]));
  const target = options.get('target') ?? '';
  const className = options.get('class_name') ?? null;
  const wrapped = /^(keys|values|entries|full)\((.*)\)$/i.exec(target);
  return {
    name: row.index_name,
    table,
    kind: row.kind,
    implementation: implementationOf(row.kind, className),
    target,
    column: unquoteIdentifier(wrapped ? wrapped[2]! : target),
    targetType: wrapped ? (wrapped[1]!.toLowerCase() as IndexTargetType) : null,
    className,
    options: Object.fromEntries([...options].filter(([k]) => k !== 'target' && k !== 'class_name')),
    cql: renderCreateIndex(keyspace, table, row),
  };
}

// ---------------------------------------------------------------------------
// Materialized views

/** A row of system_schema.views: the view's definition plus its table options. */
export interface ViewRow {
  keyspace_name: string;
  view_name: string;
  base_table_name: string;
  where_clause: string;
  include_all_columns: boolean;
  [option: string]: unknown;
}

/** Columns of system_schema.views that are not settable view options. */
const VIEW_NOT_OPTIONS = new Set([
  'keyspace_name',
  'view_name',
  'base_table_id',
  'base_table_name',
  'include_all_columns',
  'where_clause',
  'id',
]);

const byPosition = (a: ColumnInfo, b: ColumnInfo) => a.position - b.position;

/** CREATE MATERIALIZED VIEW for `row`, whose own columns (and primary key) are `columns`. */
export function renderCreateView(row: ViewRow, columns: ColumnInfo[]): string {
  const partition = columns.filter((c) => c.kind === 'partition_key').sort(byPosition);
  const clustering = columns.filter((c) => c.kind === 'clustering').sort(byPosition);
  const others = columns
    .filter((c) => c.kind === 'regular' || c.kind === 'static')
    .sort((a, b) => byCodePoint(a.name, b.name));
  const names = (cols: ColumnInfo[]) => cols.map((c) => cqlIdentifier(c.name)).join(', ');

  const selected = row.include_all_columns ? '*' : names([...partition, ...clustering, ...others]);
  const partitionKey = partition.length === 1 ? names(partition) : `(${names(partition)})`;
  const primaryKey = `(${[partitionKey, ...clustering.map((c) => cqlIdentifier(c.name))].join(', ')})`;

  const withParts: string[] = [];
  if (clustering.length > 0) {
    withParts.push(
      `CLUSTERING ORDER BY (${clustering.map((c) => `${cqlIdentifier(c.name)} ${c.clustering_order}`).join(', ')})`,
    );
  }
  withParts.push(...optionClauses(row, VIEW_NOT_OPTIONS));

  const lines = [
    `CREATE MATERIALIZED VIEW ${qualifiedName(row.keyspace_name, row.view_name)} AS`,
    `    SELECT ${selected}`,
    `    FROM ${qualifiedName(row.keyspace_name, row.base_table_name)}`,
    `    WHERE ${row.where_clause}`,
    `    PRIMARY KEY ${primaryKey}`,
  ];
  if (withParts.length > 0) lines.push(`    WITH ${withParts.join('\n    AND ')}`);
  return `${lines.join('\n')};`;
}

export function toViewInfo(row: ViewRow, columns: ColumnInfo[]): ViewInfo {
  return {
    keyspace: row.keyspace_name,
    name: row.view_name,
    baseTable: row.base_table_name,
    whereClause: text(row.where_clause),
    includeAllColumns: row.include_all_columns === true,
    columns,
    cql: renderCreateView(row, columns),
  };
}

// ---------------------------------------------------------------------------
// User-defined types

/** A row of system_schema.types. */
export interface TypeRow {
  keyspace_name: string;
  type_name: string;
  field_names: unknown;
  field_types: unknown;
}

export function toUserTypeInfo(row: TypeRow): UserTypeInfo {
  const names = textList(row.field_names);
  const types = textList(row.field_types);
  const fields = names.map((name, i) => ({ name, type: types[i] ?? '' }));
  const defs = fields.map((f) => `${cqlIdentifier(f.name)} ${f.type}`);
  return {
    keyspace: row.keyspace_name,
    name: row.type_name,
    fields,
    usedBy: [],
    cql: `CREATE TYPE ${qualifiedName(row.keyspace_name, row.type_name)} (\n    ${defs.join(',\n    ')}\n);`,
  };
}

/** Names a CQL type refers to: `frozen<map<text, "Money">>` → frozen, map, text, Money. */
function namesIn(cqlType: string): string[] {
  return (cqlType.match(/"(?:[^"]|"")*"|[A-Za-z_][A-Za-z0-9_]*/g) ?? []).map(unquoteIdentifier);
}

/**
 * For each type, the tables using it: with a column whose CQL type names it,
 * or names a type that uses it (at any depth). `columns` are the keyspace's
 * system_schema.columns rows; views are left out (they repeat their base
 * table's columns), and so are names that are not one of `types`.
 */
export function typeUsage(types: UserTypeInfo[], columns: { table: string; type: string }[]): Map<string, string[]> {
  const names = new Set(types.map((t) => t.name));
  // The types each type uses, then everything reachable from them.
  const uses = new Map(
    types.map((t) => [t.name, new Set(t.fields.flatMap((f) => namesIn(f.type)).filter((n) => names.has(n) && n !== t.name))]),
  );
  const reachable = (start: Set<string>): Set<string> => {
    const seen = new Set<string>();
    const stack = [...start];
    while (stack.length > 0) {
      const name = stack.pop()!;
      if (seen.has(name)) continue;
      seen.add(name);
      stack.push(...(uses.get(name) ?? []));
    }
    return seen;
  };
  const usage = new Map(types.map((t) => [t.name, new Set<string>()]));
  for (const { table, type } of columns) {
    for (const name of reachable(new Set(namesIn(type).filter((n) => names.has(n))))) usage.get(name)!.add(table);
  }
  return new Map([...usage].map(([name, tables]) => [name, [...tables].sort(byCodePoint)]));
}

/**
 * The types in an order that creates each one after the types its fields use
 * (otherwise by name). A cycle can't exist in Cassandra; if the rows had one,
 * the types in it would keep their name order.
 */
export function sortTypesByDependency(types: UserTypeInfo[]): UserTypeInfo[] {
  const byName = new Map(types.map((t) => [t.name, t]));
  const sorted: UserTypeInfo[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (t: UserTypeInfo) => {
    if (state.has(t.name)) return;
    state.set(t.name, 'visiting');
    const uses = new Set(t.fields.flatMap((f) => namesIn(f.type)));
    for (const name of [...uses].sort(byCodePoint)) {
      const dependency = byName.get(name);
      if (dependency && dependency !== t) visit(dependency);
    }
    state.set(t.name, 'done');
    sorted.push(t);
  };
  for (const t of [...types].sort((a, b) => byCodePoint(a.name, b.name))) visit(t);
  return sorted;
}

// ---------------------------------------------------------------------------
// Functions and aggregates

/** A row of system_schema.functions. */
export interface FunctionRow {
  keyspace_name: string;
  function_name: string;
  argument_names: unknown;
  argument_types: unknown;
  return_type: string;
  language: string;
  body: string;
  called_on_null_input: boolean;
}

/** A row of system_schema.aggregates. */
export interface AggregateRow {
  keyspace_name: string;
  aggregate_name: string;
  argument_types: unknown;
  return_type: string;
  state_func: string;
  state_type: string;
  final_func: string | null;
  initcond: string | null;
}

const signature = (name: string, types: string[]) => `${name}(${types.join(', ')})`;

export function toFunctionInfo(row: FunctionRow): FunctionInfo {
  const types = textList(row.argument_types);
  const names = textList(row.argument_names);
  const args = types.map((type, i) => ({ name: names[i] ?? `arg${i}`, type }));
  const body = text(row.body);
  const calledOnNullInput = row.called_on_null_input === true;
  // $$...$$ can't hold a body that contains $$ itself; a quoted string can.
  const quotedBody = body.includes('$$') ? quoteString(body) : `$$${body}$$`;
  const cql = [
    `CREATE FUNCTION ${qualifiedName(row.keyspace_name, row.function_name)}(${args
      .map((a) => `${cqlIdentifier(a.name)} ${a.type}`)
      .join(', ')})`,
    `    ${calledOnNullInput ? 'CALLED' : 'RETURNS NULL'} ON NULL INPUT`,
    `    RETURNS ${row.return_type}`,
    `    LANGUAGE ${row.language}`,
    `    AS ${quotedBody};`,
  ].join('\n');
  return {
    keyspace: row.keyspace_name,
    name: row.function_name,
    signature: signature(row.function_name, types),
    arguments: args,
    returnType: text(row.return_type),
    language: text(row.language),
    body,
    calledOnNullInput,
    cql,
  };
}

export function toAggregateInfo(row: AggregateRow): AggregateInfo {
  const types = textList(row.argument_types);
  const finalFunction = textOrNull(row.final_func);
  const initialCondition = textOrNull(row.initcond);
  const lines = [
    `CREATE AGGREGATE ${qualifiedName(row.keyspace_name, row.aggregate_name)}(${types.join(', ')})`,
    // The functions live in the same keyspace; system_schema stores their names only.
    `    SFUNC ${cqlIdentifier(text(row.state_func))}`,
    `    STYPE ${row.state_type}`,
  ];
  if (finalFunction) lines.push(`    FINALFUNC ${cqlIdentifier(finalFunction)}`);
  // Stored as the CQL literal it was written as, e.g. `(0, 0)` or `{}`.
  if (initialCondition) lines.push(`    INITCOND ${initialCondition}`);
  return {
    keyspace: row.keyspace_name,
    name: row.aggregate_name,
    signature: signature(row.aggregate_name, types),
    argumentTypes: types,
    returnType: text(row.return_type),
    stateFunction: text(row.state_func),
    stateType: text(row.state_type),
    finalFunction,
    initialCondition,
    cql: `${lines.join('\n')};`,
  };
}

const bySignature = <T extends { name: string; signature: string }>(a: T, b: T) =>
  byCodePoint(a.name, b.name) || byCodePoint(a.signature, b.signature);

// ---------------------------------------------------------------------------
// Queries

async function select(client: CassandraClient, query: string, params: unknown[]): Promise<Record<string, unknown>[]> {
  const result = await client.execute(query, params, { prepare: true });
  return result.rows as unknown as Record<string, unknown>[];
}

/** The secondary indexes of `keyspace.table`, by name. */
export async function getTableIndexes(client: CassandraClient, keyspace: string, table: string): Promise<IndexInfo[]> {
  const rows = await select(
    client,
    'SELECT index_name, kind, options FROM system_schema.indexes WHERE keyspace_name = ? AND table_name = ?',
    [keyspace, table],
  );
  return (rows as unknown as IndexRow[])
    .map((row) => toIndexInfo(keyspace, table, row))
    .sort((a, b) => byCodePoint(a.name, b.name));
}

async function viewsFrom(client: CassandraClient, rows: ViewRow[]): Promise<ViewInfo[]> {
  const views = await Promise.all(
    rows.map(async (row) => {
      // A view's columns are in system_schema.columns under its own name.
      const { columns } = await getTableSchema(client, row.keyspace_name, row.view_name);
      return toViewInfo(row, columns);
    }),
  );
  return views.sort((a, b) => byCodePoint(a.name, b.name));
}

const viewRows = async (client: CassandraClient, keyspace: string): Promise<ViewRow[]> =>
  (await select(client, 'SELECT * FROM system_schema.views WHERE keyspace_name = ?', [keyspace])) as unknown as ViewRow[];

/** The materialized views of `keyspace` (only those built on `baseTable`, when given), by name. */
export async function getViews(client: CassandraClient, keyspace: string, baseTable?: string): Promise<ViewInfo[]> {
  // base_table_name is not part of the key, so the views of one table are picked here.
  const rows = await viewRows(client, keyspace);
  return viewsFrom(
    client,
    baseTable === undefined ? rows : rows.filter((row) => row.base_table_name === baseTable),
  );
}

/**
 * For the table schema route, from one read of the keyspace's views: those
 * built on `name`, and the view called `name` itself (null for a table).
 */
export async function getViewsOf(
  client: CassandraClient,
  keyspace: string,
  name: string,
): Promise<{ views: ViewInfo[]; view: ViewInfo | null }> {
  const rows = await viewRows(client, keyspace);
  const [views, self] = await Promise.all([
    viewsFrom(client, rows.filter((row) => row.base_table_name === name)),
    viewsFrom(client, rows.filter((row) => row.view_name === name)),
  ]);
  return { views, view: self[0] ?? null };
}

/** The names of the materialized views of `keyspace`, by name. */
export async function getViewNames(client: CassandraClient, keyspace: string): Promise<string[]> {
  const rows = await select(client, 'SELECT view_name FROM system_schema.views WHERE keyspace_name = ?', [keyspace]);
  return rows.map((row) => text(row['view_name'])).sort(byCodePoint);
}

/** The base table of the materialized view `keyspace.name`, or null when `name` is not a view. */
export async function getViewBaseTable(client: CassandraClient, keyspace: string, name: string): Promise<string | null> {
  const rows = await select(
    client,
    'SELECT base_table_name FROM system_schema.views WHERE keyspace_name = ? AND view_name = ?',
    [keyspace, name],
  );
  return rows[0] ? text(rows[0]['base_table_name']) : null;
}

/** The materialized view `keyspace.name`, or null when there is none. */
export async function getView(client: CassandraClient, keyspace: string, name: string): Promise<ViewInfo | null> {
  const rows = (await select(client, 'SELECT * FROM system_schema.views WHERE keyspace_name = ? AND view_name = ?', [
    keyspace,
    name,
  ])) as unknown as ViewRow[];
  return (await viewsFrom(client, rows))[0] ?? null;
}

/** The user-defined types of `keyspace`, by name. */
export async function getTypes(client: CassandraClient, keyspace: string): Promise<UserTypeInfo[]> {
  const rows = await select(
    client,
    'SELECT keyspace_name, type_name, field_names, field_types FROM system_schema.types WHERE keyspace_name = ?',
    [keyspace],
  );
  return (rows as unknown as TypeRow[]).map(toUserTypeInfo).sort((a, b) => byCodePoint(a.name, b.name));
}

/** The user-defined functions of `keyspace`, by name, then signature. */
export async function getFunctions(client: CassandraClient, keyspace: string): Promise<FunctionInfo[]> {
  const rows = await select(
    client,
    'SELECT keyspace_name, function_name, argument_names, argument_types, return_type, language, body, called_on_null_input FROM system_schema.functions WHERE keyspace_name = ?',
    [keyspace],
  );
  return (rows as unknown as FunctionRow[]).map(toFunctionInfo).sort(bySignature);
}

/** The user-defined aggregates of `keyspace`, by name, then signature. */
export async function getAggregates(client: CassandraClient, keyspace: string): Promise<AggregateInfo[]> {
  const rows = await select(
    client,
    'SELECT keyspace_name, aggregate_name, argument_types, return_type, state_func, state_type, final_func, initcond FROM system_schema.aggregates WHERE keyspace_name = ?',
    [keyspace],
  );
  return (rows as unknown as AggregateRow[]).map(toAggregateInfo).sort(bySignature);
}

/**
 * The replication settings of `keyspace` and everything in it but its
 * tables (empty lists when it has none of them), each type with the tables
 * that use it; null when the keyspace doesn't exist.
 */
export async function getKeyspaceObjects(client: CassandraClient, keyspace: string): Promise<KeyspaceObjects | null> {
  const [keyspaceRow] = await select(
    client,
    'SELECT replication, durable_writes FROM system_schema.keyspaces WHERE keyspace_name = ?',
    [keyspace],
  );
  if (!keyspaceRow) return null;
  const [views, types, functions, aggregates, columns, tables] = await Promise.all([
    getViews(client, keyspace),
    getTypes(client, keyspace),
    getFunctions(client, keyspace),
    getAggregates(client, keyspace),
    select(client, 'SELECT table_name, type FROM system_schema.columns WHERE keyspace_name = ?', [keyspace]),
    select(client, 'SELECT table_name FROM system_schema.tables WHERE keyspace_name = ?', [keyspace]),
  ]);
  // system_schema.columns also has the views' columns; count the tables only.
  const tableNames = new Set(tables.map((t) => text(t['table_name'])));
  const usage = typeUsage(
    types,
    columns
      .map((c) => ({ table: text(c['table_name']), type: text(c['type']) }))
      .filter((c) => tableNames.has(c.table)),
  );
  return {
    replication: Object.fromEntries((entriesOf(keyspaceRow['replication']) ?? []).map(([k, v]) => [k, text(v)])),
    durableWrites: keyspaceRow['durable_writes'] !== false,
    views,
    types: types.map((t) => ({ ...t, usedBy: usage.get(t.name) ?? [] })),
    functions,
    aggregates,
  };
}

// ---------------------------------------------------------------------------
// Table options

/** `org.apache.cassandra.db.compaction.SizeTieredCompactionStrategy` → `SizeTieredCompactionStrategy`. */
const shortClass = (name: string) => name.split('.').pop() ?? name;

/** The options of a system_schema.tables row that ALTER TABLE can change (maps as Map or plain objects). */
export function toTableOptions(row: Record<string, unknown>): TableOptions {
  const map = (value: unknown) => new Map((entriesOf(value) ?? []).map(([k, v]) => [k, text(v)]));
  const compaction = map(row['compaction']).get('class');
  const compression = map(row['compression']);
  const caching = map(row['caching']);
  const keys = caching.get('keys');
  const rows = caching.get('rows_per_partition');
  const rowsPerPartition: TableCaching['rowsPerPartition'] | null =
    rows === 'ALL' || rows === 'NONE' ? rows : rows !== undefined && /^\d+$/.test(rows) ? Number(rows) : null;
  return {
    comment: text(row['comment']),
    defaultTimeToLive: Number(row['default_time_to_live'] ?? 0),
    gcGraceSeconds: Number(row['gc_grace_seconds'] ?? 0),
    compaction: compaction ? shortClass(compaction) : null,
    compression:
      compression.get('enabled') === 'false'
        ? 'none'
        : compression.has('class')
          ? shortClass(compression.get('class')!)
          : compression.has('sstable_compression')
            ? shortClass(compression.get('sstable_compression')!)
            : null,
    caching: (keys === 'ALL' || keys === 'NONE') && rowsPerPartition !== null ? { keys, rowsPerPartition } : null,
  };
}

/** The current options of the table `keyspace.table`, or null when there is no such table. */
export async function getTableOptions(client: CassandraClient, keyspace: string, table: string): Promise<TableOptions | null> {
  const [row] = await select(
    client,
    'SELECT comment, default_time_to_live, gc_grace_seconds, compaction, compression, caching FROM system_schema.tables WHERE keyspace_name = ? AND table_name = ?',
    [keyspace, table],
  );
  return row ? toTableOptions(row) : null;
}
