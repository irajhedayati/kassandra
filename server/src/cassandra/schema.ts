/**
 * Schema introspection; queries system_schema.keyspaces / .tables / .columns.
 * Mirrors legacy/src/database/model.py SchemaInspector (lines 250–376).
 *
 * System keyspaces filtered out:
 *   system, system_auth, system_schema, system_distributed,
 *   system_traces, system_views, system_virtual_schema
 */
import type { Client as CassandraClient } from 'cassandra-driver';
import type {
  ColumnInfo,
  ColumnKind,
  ClusteringOrder,
  TableSchema,
} from '@kassandra/shared';

const SYSTEM_KEYSPACES = new Set<string>([
  'system',
  'system_auth',
  'system_schema',
  'system_distributed',
  'system_traces',
  'system_views',
  'system_virtual_schema',
]);

const KIND_VALUES: ReadonlySet<ColumnKind> = new Set<ColumnKind>([
  'partition_key',
  'clustering',
  'regular',
  'static',
]);

function normalizeKind(raw: unknown): ColumnKind {
  if (typeof raw === 'string' && KIND_VALUES.has(raw as ColumnKind)) {
    return raw as ColumnKind;
  }
  return 'regular';
}

function normalizeClusteringOrder(raw: unknown): ClusteringOrder {
  if (typeof raw === 'string') {
    const upper = raw.toUpperCase();
    if (upper === 'DESC') return 'DESC';
  }
  return 'ASC';
}

export async function getKeyspaces(client: CassandraClient): Promise<string[]> {
  const result = await client.execute(
    'SELECT keyspace_name FROM system_schema.keyspaces',
    [],
    { prepare: true },
  );
  const names: string[] = [];
  for (const row of result.rows) {
    const name = row['keyspace_name'];
    if (typeof name === 'string' && !SYSTEM_KEYSPACES.has(name)) {
      names.push(name);
    }
  }
  names.sort((a, b) => a.localeCompare(b));
  return names;
}

/** Whether `keyspace` exists (system keyspaces included). */
export async function keyspaceExists(client: CassandraClient, keyspace: string): Promise<boolean> {
  const result = await client.execute(
    'SELECT keyspace_name FROM system_schema.keyspaces WHERE keyspace_name = ?',
    [keyspace],
    { prepare: true },
  );
  return result.rows.length > 0;
}

export async function getTables(
  client: CassandraClient,
  keyspace: string,
): Promise<string[]> {
  const result = await client.execute(
    'SELECT table_name FROM system_schema.tables WHERE keyspace_name = ?',
    [keyspace],
    { prepare: true },
  );
  const names: string[] = [];
  for (const row of result.rows) {
    const name = row['table_name'];
    if (typeof name === 'string') {
      names.push(name);
    }
  }
  names.sort((a, b) => a.localeCompare(b));
  return names;
}

/** A row of system_schema.columns, or null when it lacks a name or type. */
export function toColumnInfo(row: Record<string, unknown>): ColumnInfo | null {
  const name = row['column_name'];
  const cqlType = row['type'];
  if (typeof name !== 'string' || typeof cqlType !== 'string') return null;
  const positionRaw = row['position'];
  const position =
    typeof positionRaw === 'number' ? positionRaw : typeof positionRaw === 'bigint' ? Number(positionRaw) : -1;
  return {
    name,
    cql_type: cqlType,
    kind: normalizeKind(row['kind']),
    position,
    clustering_order: normalizeClusteringOrder(row['clustering_order']),
  };
}

const KIND_ORDER: Record<ColumnKind, number> = { partition_key: 0, clustering: 1, regular: 2, static: 3 };

/**
 * Partition keys first, then clustering columns (each by position), then the
 * regular and static columns, alphabetically.
 */
export function sortColumns(columns: ColumnInfo[]): ColumnInfo[] {
  return [...columns].sort((a, b) => {
    const ao = KIND_ORDER[a.kind];
    const bo = KIND_ORDER[b.kind];
    if (ao !== bo) return ao - bo;
    if (a.kind === 'partition_key' || a.kind === 'clustering') return a.position - b.position;
    return a.name.localeCompare(b.name);
  });
}

export async function getTableSchema(
  client: CassandraClient,
  keyspace: string,
  table: string,
): Promise<TableSchema> {
  const result = await client.execute(
    'SELECT column_name, type, kind, position, clustering_order FROM system_schema.columns WHERE keyspace_name = ? AND table_name = ?',
    [keyspace, table],
    { prepare: true },
  );

  const columns = sortColumns(
    result.rows.map((row) => toColumnInfo(row as unknown as Record<string, unknown>)).filter((c) => c !== null),
  );

  return {
    keyspace,
    table_name: table,
    columns,
  };
}
