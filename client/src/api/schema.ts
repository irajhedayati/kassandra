import type {
  AlterKeyspaceRequest,
  AlterTableChange,
  ClusterCapabilities,
  CreateIndexRequest,
  CreateKeyspaceRequest,
  CreateTableRequest,
  KeyspaceList,
  KeyspaceObjects,
  SchemaChangeResult,
  SchemaCql,
  TableList,
  TableSchema,
} from '@kassandra/shared';
import { apiGet, apiSend } from './client.js';

/**
 * Schema introspection client.
 * Mirrors server routes mounted at /api/schema.
 */

export function listKeyspaces(): Promise<KeyspaceList> {
  return apiGet<KeyspaceList>('/api/schema/keyspaces');
}

export function listTables(keyspace: string): Promise<TableList> {
  return apiGet<TableList>(
    `/api/schema/keyspaces/${encodeURIComponent(keyspace)}/tables`,
  );
}

/** The table's (or view's) columns, plus its indexes and the views built on it. */
export function getSchema(keyspace: string, table: string): Promise<TableSchema> {
  return apiGet<TableSchema>(
    `/api/schema/keyspaces/${encodeURIComponent(keyspace)}/tables/${encodeURIComponent(table)}`,
  );
}

export function createKeyspace(req: CreateKeyspaceRequest): Promise<{ keyspace: string }> {
  return apiSend<{ keyspace: string }>('POST', '/api/schema/keyspaces', req);
}

export function createTable(req: CreateTableRequest): Promise<{ table: string }> {
  return apiSend<{ table: string }>(
    'POST',
    `/api/schema/keyspaces/${encodeURIComponent(req.keyspace)}/tables`,
    req,
  );
}

/** The keyspace's views, user-defined types, functions and aggregates (each with its CREATE statement). */
export function getKeyspaceObjects(keyspace: string): Promise<KeyspaceObjects> {
  return apiGet<KeyspaceObjects>(`/api/schema/keyspaces/${encodeURIComponent(keyspace)}/objects`);
}

/** The keyspace's CREATE KEYSPACE statement, then its CREATE TYPE, FUNCTION and AGGREGATE statements. */
export function getKeyspaceCql(keyspace: string): Promise<SchemaCql> {
  return apiGet<SchemaCql>(`/api/schema/keyspaces/${encodeURIComponent(keyspace)}/cql`);
}

/**
 * The table's CREATE TABLE statement, followed by its CREATE INDEX and CREATE
 * MATERIALIZED VIEW statements; for a view, its CREATE MATERIALIZED VIEW.
 */
export function getTableCql(keyspace: string, table: string): Promise<SchemaCql> {
  return apiGet<SchemaCql>(
    `/api/schema/keyspaces/${encodeURIComponent(keyspace)}/tables/${encodeURIComponent(table)}/cql`,
  );
}

const keyspacePath = (keyspace: string) => `/api/schema/keyspaces/${encodeURIComponent(keyspace)}`;
const tablePath = (keyspace: string, table: string) => `${keyspacePath(keyspace)}/tables/${encodeURIComponent(table)}`;
const ifExistsQuery = (ifExists: boolean) => (ifExists ? '?ifExists=true' : '');

/** ALTER KEYSPACE: the new replication and/or durable writes. */
export function alterKeyspace(keyspace: string, req: AlterKeyspaceRequest): Promise<SchemaChangeResult> {
  return apiSend<SchemaChangeResult>('PATCH', keyspacePath(keyspace), req);
}

/** DROP KEYSPACE; the server also forgets its favorite and table metadata. */
export function dropKeyspace(keyspace: string, { ifExists = false } = {}): Promise<SchemaChangeResult> {
  return apiSend<SchemaChangeResult>('DELETE', `${keyspacePath(keyspace)}${ifExistsQuery(ifExists)}`);
}

/** ALTER TABLE, one statement per change, run in order (see planAlterTable in @kassandra/shared). */
export function alterTable(keyspace: string, table: string, changes: AlterTableChange[]): Promise<SchemaChangeResult> {
  return apiSend<SchemaChangeResult>('PATCH', tablePath(keyspace, table), { changes });
}

export function truncateTable(keyspace: string, table: string): Promise<SchemaChangeResult> {
  return apiSend<SchemaChangeResult>('POST', `${tablePath(keyspace, table)}/truncate`);
}

/** DROP TABLE; the server also deletes its column metadata. */
export function dropTable(keyspace: string, table: string, { ifExists = false } = {}): Promise<SchemaChangeResult> {
  return apiSend<SchemaChangeResult>('DELETE', `${tablePath(keyspace, table)}${ifExistsQuery(ifExists)}`);
}

/** What the connected cluster supports (SAI). */
export function getCapabilities(): Promise<ClusterCapabilities> {
  return apiGet<ClusterCapabilities>('/api/schema/capabilities');
}

/** CREATE INDEX on the table (SAI refused with a 400 where the cluster doesn't support it). */
export function createIndex(keyspace: string, table: string, req: CreateIndexRequest): Promise<SchemaChangeResult> {
  return apiSend<SchemaChangeResult>('POST', `${tablePath(keyspace, table)}/indexes`, req);
}

/** DROP INDEX of one of the table's indexes. */
export function dropIndex(keyspace: string, table: string, name: string, { ifExists = false } = {}): Promise<SchemaChangeResult> {
  return apiSend<SchemaChangeResult>(
    'DELETE',
    `${tablePath(keyspace, table)}/indexes/${encodeURIComponent(name)}${ifExistsQuery(ifExists)}`,
  );
}
