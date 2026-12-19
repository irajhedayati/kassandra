/**
 * Which of the data browser's applied filters make Cassandra filter rows it
 * has read (ALLOW FILTERING, which the server adds to every filtered read):
 * a filter on a column that is neither part of the primary key nor indexed
 * for that operator. Equality needs an index on the column (on its whole
 * value for a frozen collection), CONTAINS one on its values, CONTAINS KEY one
 * on a map's keys, `m[key] =` one on a map's entries.
 */
import { indexTargetsFor, type CreateIndexTarget, type FilterCondition, type TableSchema } from '@kassandra/shared';

export interface UnindexedFilter {
  column: string;
  /** The index target that would serve the filter, for the Create index shortcut. */
  target: CreateIndexTarget;
}

function targetFor(filter: FilterCondition, cqlType: string): CreateIndexTarget {
  switch (filter.operator) {
    case 'contains':
      return 'values';
    case 'contains_key':
      return 'keys';
    case 'map_entry_eq':
      return 'entries';
    case 'eq':
      // A frozen collection is compared whole.
      return indexTargetsFor(cqlType).includes('full') ? 'full' : 'column';
  }
}

/** The filtered columns that need ALLOW FILTERING, once each, in the order of the filters. */
export function unindexedFilters(schema: Pick<TableSchema, 'columns' | 'indexes'>, filters: FilterCondition[]): UnindexedFilter[] {
  const out: UnindexedFilter[] = [];
  for (const filter of filters) {
    const column = schema.columns.find((c) => c.name === filter.column);
    if (!column || column.kind === 'partition_key' || column.kind === 'clustering') continue;
    const target = targetFor(filter, column.cql_type);
    const indexed = (schema.indexes ?? []).some(
      (i) => i.column === column.name && (i.targetType ?? 'column') === target,
    );
    if (!indexed && !out.some((u) => u.column === column.name)) out.push({ column: column.name, target });
  }
  return out;
}
