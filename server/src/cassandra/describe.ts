/**
 * CREATE KEYSPACE / CREATE TABLE statements rebuilt from system_schema, laid
 * out like `cqlsh DESCRIBE`: identifiers quoted only when needed, the
 * table's options in alphabetical order after CLUSTERING ORDER BY, and its
 * secondary indexes as CREATE INDEX statements after it, then the
 * materialized views built on it. A keyspace is followed by its types (each
 * after the types it uses), functions and aggregates, but not its tables,
 * which have their own. The other objects' statements are built in
 * schemaObjects.ts.
 *
 * The render functions take the rows as the driver returns them (maps as Map
 * or plain objects, blobs as Buffer), so they are unit-tested from fixtures.
 */
import type { Client as CassandraClient } from 'cassandra-driver';
import type { AggregateInfo, ColumnInfo, FunctionInfo, TableSchema, UserTypeInfo, ViewInfo } from '@kassandra/shared';
import { getTableSchema } from './schema.js';
import { cqlIdentifier, cqlLiteral, optionClauses } from './cqlText.js';
import {
  getAggregates,
  getFunctions,
  getTypes,
  getView,
  getViews,
  renderCreateIndex,
  sortTypesByDependency,
  type IndexRow,
} from './schemaObjects.js';

export { cqlIdentifier } from './cqlText.js';
export { renderCreateIndex, type IndexRow } from './schemaObjects.js';

/** Columns of system_schema.tables that are not settable table options. */
const NOT_OPTIONS = new Set(['keyspace_name', 'table_name', 'id', 'flags']);

/** A row of system_schema.keyspaces. */
export interface KeyspaceRow {
  keyspace_name: string;
  durable_writes: boolean;
  replication: unknown;
}

/** The keyspace-level objects written after CREATE KEYSPACE. */
export interface KeyspaceDefinitions {
  types: UserTypeInfo[];
  functions: FunctionInfo[];
  aggregates: AggregateInfo[];
}

/**
 * CREATE KEYSPACE, then the types (each after those it uses), functions and
 * aggregates (which may use the functions), as cqlsh DESCRIBE orders them.
 */
export function renderCreateKeyspace(
  row: KeyspaceRow,
  { types, functions, aggregates }: KeyspaceDefinitions = { types: [], functions: [], aggregates: [] },
): string {
  const keyspace =
    `CREATE KEYSPACE ${cqlIdentifier(row.keyspace_name)} WITH replication = ${cqlLiteral(row.replication)}` +
    ` AND durable_writes = ${row.durable_writes === false ? 'false' : 'true'};`;
  return [keyspace, ...sortTypesByDependency(types), ...functions, ...aggregates]
    .map((o) => (typeof o === 'string' ? o : o.cql))
    .join('\n\n');
}

const byPosition = (a: ColumnInfo, b: ColumnInfo) => a.position - b.position;

/**
 * CREATE TABLE for `schema`, with the options of its system_schema.tables row
 * (every column but the name, id and flags), followed by its indexes and the
 * materialized views built on it.
 */
export function renderCreateTable(
  schema: TableSchema,
  options: Record<string, unknown>,
  indexes: IndexRow[] = [],
  views: ViewInfo[] = [],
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
  withParts.push(...optionClauses(options, NOT_OPTIONS));

  const name = `${cqlIdentifier(schema.keyspace)}.${cqlIdentifier(schema.table_name)}`;
  let cql = `CREATE TABLE ${name} (\n    ${defs.join(',\n    ')}\n)`;
  if (withParts.length > 0) cql += ` WITH ${withParts.join('\n    AND ')}`;
  cql += ';';

  const indexStatements = [...indexes]
    .sort((a, b) => (a.index_name < b.index_name ? -1 : a.index_name > b.index_name ? 1 : 0))
    .map((i) => renderCreateIndex(schema.keyspace, schema.table_name, i));
  const viewStatements = [...views].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((v) => v.cql);
  return [cql, ...indexStatements, ...viewStatements].join('\n\n');
}

function notFound(message: string): Error {
  const err = new Error(message);
  (err as { status?: number }).status = 404;
  return err;
}

/** CREATE KEYSPACE for `keyspace` and its types, functions and aggregates; 404 when it doesn't exist. */
export async function describeKeyspace(client: CassandraClient, keyspace: string): Promise<string> {
  const result = await client.execute(
    'SELECT keyspace_name, durable_writes, replication FROM system_schema.keyspaces WHERE keyspace_name = ?',
    [keyspace],
    { prepare: true },
  );
  const row = result.rows[0];
  if (!row) throw notFound(`Keyspace ${keyspace} not found.`);
  const [types, functions, aggregates] = await Promise.all([
    getTypes(client, keyspace),
    getFunctions(client, keyspace),
    getAggregates(client, keyspace),
  ]);
  return renderCreateKeyspace(row as unknown as KeyspaceRow, { types, functions, aggregates });
}

/**
 * CREATE TABLE (then its CREATE INDEX and CREATE MATERIALIZED VIEW statements)
 * for `keyspace.table`, or CREATE MATERIALIZED VIEW when `table` is a view;
 * 404 when it is neither.
 */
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
  if (!row) {
    const view = await getView(client, keyspace, table);
    if (view) return view.cql;
    throw notFound(`Table ${keyspace}.${table} not found.`);
  }
  const [schema, indexes, views] = await Promise.all([
    getTableSchema(client, keyspace, table),
    client.execute(
      'SELECT index_name, kind, options FROM system_schema.indexes WHERE keyspace_name = ? AND table_name = ?',
      [keyspace, table],
      { prepare: true },
    ),
    getViews(client, keyspace, table),
  ]);
  return renderCreateTable(
    schema,
    { ...(row as unknown as Record<string, unknown>) },
    indexes.rows as unknown as IndexRow[],
    views,
  );
}
