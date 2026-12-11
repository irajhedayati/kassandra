import type {
  CreateKeyspaceRequest,
  CreateTableRequest,
  KeyspaceList,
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

/** The keyspace's CREATE KEYSPACE statement. */
export function getKeyspaceCql(keyspace: string): Promise<SchemaCql> {
  return apiGet<SchemaCql>(`/api/schema/keyspaces/${encodeURIComponent(keyspace)}/cql`);
}

/** The table's CREATE TABLE statement, followed by its CREATE INDEX statements. */
export function getTableCql(keyspace: string, table: string): Promise<SchemaCql> {
  return apiGet<SchemaCql>(
    `/api/schema/keyspaces/${encodeURIComponent(keyspace)}/tables/${encodeURIComponent(table)}/cql`,
  );
}
