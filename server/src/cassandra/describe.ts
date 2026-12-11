/**
 * CREATE KEYSPACE / CREATE TABLE statements rebuilt from system_schema, laid
 * out like `cqlsh DESCRIBE`: identifiers quoted only when needed, the
 * table's options in alphabetical order after CLUSTERING ORDER BY, and its
 * secondary indexes as CREATE INDEX statements after it.
 *
 * The render functions take the rows as the driver returns them (maps as Map
 * or plain objects, blobs as Buffer), so they are unit-tested from fixtures.
 */
import type { Client as CassandraClient } from 'cassandra-driver';
import type { ColumnInfo, TableSchema } from '@kassandra/shared';
import { getTableSchema } from './schema.js';

/**
 * Reserved CQL keywords (Cassandra 3 to 5): names that are one must be quoted.
 * Quoting a name that doesn't need it is harmless, so the list errs on the
 * side of including words.
 */
const RESERVED = new Set([
  'add', 'allow', 'alter', 'and', 'apply', 'asc', 'authorize', 'batch', 'begin', 'between', 'by',
  'columnfamily', 'create', 'default', 'delete', 'desc', 'describe', 'drop', 'entries', 'execute',
  'for', 'from', 'full', 'grant', 'if', 'in', 'index', 'infinity', 'insert', 'into', 'is',
  'keyspace', 'limit', 'materialized', 'mbean', 'mbeans', 'modify', 'nan', 'norecursive', 'not',
  'null', 'of', 'on', 'or', 'order', 'primary', 'rename', 'replace', 'restrict', 'revoke', 'schema',
  'select', 'set', 'table', 'to', 'token', 'truncate', 'unlogged', 'unrestrict', 'unset', 'update',
  'use', 'using', 'view', 'where', 'with',
]);

/** A CQL identifier, double-quoted only when it isn't a plain lower-case, non-reserved name. */
export function cqlIdentifier(name: string): string {
  if (/^[a-z][a-z0-9_]*$/.test(name) && !RESERVED.has(name)) return name;
  return `"${name.replace(/"/g, '""')}"`;
}

const quoteString = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/** Options Cassandra stores as doubles; shown with a decimal point, as cqlsh does. */
const DOUBLE_OPTIONS = new Set([
  'bloom_filter_fp_chance',
  'crc_check_chance',
  'dclocal_read_repair_chance',
  'read_repair_chance',
]);

/** Columns of system_schema.tables that are not settable table options. */
const NOT_OPTIONS = new Set(['keyspace_name', 'table_name', 'id', 'flags']);

function entriesOf(value: unknown): [string, unknown][] | null {
  if (value instanceof Map) return [...value.entries()].map(([k, v]) => [String(k), v]);
  if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value)) {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) return Object.entries(value);
  }
  return null;
}

/** A CQL literal for a table/keyspace option value. */
function cqlLiteral(value: unknown, double = false): string {
  if (typeof value === 'string') return quoteString(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return double && Number.isInteger(value) ? value.toFixed(1) : String(value);
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex')}`;
  const entries = entriesOf(value);
  if (entries) return `{${entries.map(([k, v]) => `${quoteString(k)}: ${cqlLiteral(v)}`).join(', ')}}`;
  // Driver numeric types (Long, BigDecimal, ...) print as their CQL literal.
  return String(value);
}

/** A row of system_schema.keyspaces. */
export interface KeyspaceRow {
  keyspace_name: string;
  durable_writes: boolean;
  replication: unknown;
}

export function renderCreateKeyspace(row: KeyspaceRow): string {
  return (
    `CREATE KEYSPACE ${cqlIdentifier(row.keyspace_name)} WITH replication = ${cqlLiteral(row.replication)}` +
    ` AND durable_writes = ${row.durable_writes === false ? 'false' : 'true'};`
  );
}

/** A row of system_schema.indexes. */
export interface IndexRow {
  index_name: string;
  kind: string;
  options: unknown;
}

export function renderCreateIndex(keyspace: string, table: string, row: IndexRow): string {
  const options = new Map(entriesOf(row.options) ?? []);
  // Stored already in CQL form: `v`, `"Name"`, `keys(m)`, `entries(m)`, `full(f)`.
  const target = String(options.get('target') ?? '');
  const on = `${cqlIdentifier(row.index_name)} ON ${cqlIdentifier(keyspace)}.${cqlIdentifier(table)} (${target})`;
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

const byPosition = (a: ColumnInfo, b: ColumnInfo) => a.position - b.position;

/**
 * CREATE TABLE for `schema`, with the options of its system_schema.tables row
 * (every column but the name, id and flags), followed by its indexes.
 */
export function renderCreateTable(
  schema: TableSchema,
  options: Record<string, unknown>,
  indexes: IndexRow[] = [],
): string {
  const partition = schema.columns.filter((c) => c.kind === 'partition_key').sort(byPosition);
  const clustering = schema.columns.filter((c) => c.kind === 'clustering').sort(byPosition);
  const others = schema.columns
    .filter((c) => c.kind === 'regular' || c.kind === 'static')
    // By code point, as Cassandra orders them (not by locale).
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  // One partition key and no clustering: `k int PRIMARY KEY`, as cqlsh writes it.
  const inlineKey = partition.length === 1 && clustering.length === 0;

  const defs = [...partition, ...clustering, ...others].map(
    (c) =>
      `${cqlIdentifier(c.name)} ${c.cql_type}${c.kind === 'static' ? ' static' : ''}` +
      (inlineKey && c.kind === 'partition_key' ? ' PRIMARY KEY' : ''),
  );
  if (!inlineKey) {
    const names = (cols: ColumnInfo[]) => cols.map((c) => cqlIdentifier(c.name)).join(', ');
    const partitionKey = partition.length === 1 ? names(partition) : `(${names(partition)})`;
    defs.push(`PRIMARY KEY (${[partitionKey, ...clustering.map((c) => cqlIdentifier(c.name))].join(', ')})`);
  }

  const withParts: string[] = [];
  if (clustering.length > 0) {
    withParts.push(
      `CLUSTERING ORDER BY (${clustering.map((c) => `${cqlIdentifier(c.name)} ${c.clustering_order}`).join(', ')})`,
    );
  }
  for (const name of Object.keys(options).sort()) {
    const value = options[name];
    if (NOT_OPTIONS.has(name) || value === null || value === undefined) continue;
    withParts.push(`${name} = ${cqlLiteral(value, DOUBLE_OPTIONS.has(name))}`);
  }

  const name = `${cqlIdentifier(schema.keyspace)}.${cqlIdentifier(schema.table_name)}`;
  let cql = `CREATE TABLE ${name} (\n    ${defs.join(',\n    ')}\n)`;
  if (withParts.length > 0) cql += ` WITH ${withParts.join('\n    AND ')}`;
  cql += ';';

  const indexStatements = [...indexes]
    .sort((a, b) => (a.index_name < b.index_name ? -1 : a.index_name > b.index_name ? 1 : 0))
    .map((i) => renderCreateIndex(schema.keyspace, schema.table_name, i));
  return [cql, ...indexStatements].join('\n\n');
}

function notFound(message: string): Error {
  const err = new Error(message);
  (err as { status?: number }).status = 404;
  return err;
}

/** CREATE KEYSPACE for `keyspace`; 404 when it doesn't exist. */
export async function describeKeyspace(client: CassandraClient, keyspace: string): Promise<string> {
  const result = await client.execute(
    'SELECT keyspace_name, durable_writes, replication FROM system_schema.keyspaces WHERE keyspace_name = ?',
    [keyspace],
    { prepare: true },
  );
  const row = result.rows[0];
  if (!row) throw notFound(`Keyspace ${keyspace} not found.`);
  return renderCreateKeyspace(row as unknown as KeyspaceRow);
}

/** CREATE TABLE (and CREATE INDEX) for `keyspace.table`; 404 when it doesn't exist. */
export async function describeTable(
  client: CassandraClient,
  keyspace: string,
  table: string,
): Promise<string> {
  const options = await client.execute(
    'SELECT * FROM system_schema.tables WHERE keyspace_name = ? AND table_name = ?',
    [keyspace, table],
    { prepare: true },
  );
  const row = options.rows[0];
  if (!row) throw notFound(`Table ${keyspace}.${table} not found.`);
  const [schema, indexes] = await Promise.all([
    getTableSchema(client, keyspace, table),
    client.execute(
      'SELECT index_name, kind, options FROM system_schema.indexes WHERE keyspace_name = ? AND table_name = ?',
      [keyspace, table],
      { prepare: true },
    ),
  ]);
  return renderCreateTable(
    schema,
    { ...(row as unknown as Record<string, unknown>) },
    indexes.rows as unknown as IndexRow[],
  );
}
