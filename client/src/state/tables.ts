/**
 * The selected table's schema, as the data grid, forms and Table Info load it
 * (one cached query per table), and whether it is a materialized view, which
 * is read-only: Cassandra writes it from its base table, so there is no
 * Insert, Edit or Delete for it (the server refuses them too).
 */
import { useQuery } from '@tanstack/react-query';
import type { TableSchema, ViewInfo } from '@kassandra/shared';
import { getSchema } from '../api/schema.js';

export function useTableSchema(keyspace: string | null, table: string | null) {
  return useQuery<TableSchema>({
    queryKey: ['schema', keyspace, table],
    queryFn: () => getSchema(keyspace!, table!),
    enabled: !!keyspace && !!table,
  });
}

/** The definition of `keyspace.table` when it is a materialized view; null for a table (or while it loads). */
export function useViewDefinition(keyspace: string | null, table: string | null): ViewInfo | null {
  return useTableSchema(keyspace, table).data?.view ?? null;
}
