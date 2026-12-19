import { describe, expect, it } from 'vitest';
import type { ColumnInfo, FilterCondition, IndexInfo, TableSchema } from '@kassandra/shared';
import { unindexedFilters } from './allowFiltering.js';

const col = (name: string, cql_type: string, kind: ColumnInfo['kind'] = 'regular', position = -1): ColumnInfo => ({
  name,
  cql_type,
  kind,
  position,
  clustering_order: 'ASC',
});
const index = (column: string, targetType: IndexInfo['targetType'] = null): IndexInfo => ({
  name: `i_${column}_${targetType ?? 'col'}`,
  table: 't',
  kind: 'COMPOSITES',
  implementation: 'secondary',
  target: column,
  column,
  targetType,
  className: null,
  options: {},
  cql: '',
});
const schema = (indexes: IndexInfo[] = []): Pick<TableSchema, 'columns' | 'indexes'> => ({
  columns: [
    col('id', 'uuid', 'partition_key', 0),
    col('at', 'timestamp', 'clustering', 0),
    col('status', 'text'),
    col('region', 'text', 'static'),
    col('tags', 'set<text>'),
    col('attrs', 'map<text, text>'),
    col('frozen_tags', 'frozen<set<text>>'),
  ],
  indexes,
});
const eq = (column: string): FilterCondition => ({ column, operator: 'eq', value: 'x' });

describe('unindexedFilters', () => {
  it('leaves out partition key and clustering key filters', () => {
    expect(unindexedFilters(schema(), [eq('id'), eq('at')])).toEqual([]);
  });

  it('lists regular and static columns without an index, once each', () => {
    expect(unindexedFilters(schema(), [eq('status'), eq('region'), eq('status')])).toEqual([
      { column: 'status', target: 'column' },
      { column: 'region', target: 'column' },
    ]);
  });

  it('leaves out an indexed column', () => {
    expect(unindexedFilters(schema([index('status')]), [eq('status')])).toEqual([]);
  });

  it("needs the index for the filter's operator", () => {
    const filters: FilterCondition[] = [
      { column: 'tags', operator: 'contains', value: 'a' },
      { column: 'attrs', operator: 'contains_key', value: 'k' },
    ];
    expect(unindexedFilters(schema(), filters)).toEqual([
      { column: 'tags', target: 'values' },
      { column: 'attrs', target: 'keys' },
    ]);
    // An index on the map's values doesn't serve CONTAINS KEY; one on its keys does.
    expect(unindexedFilters(schema([index('tags', 'values'), index('attrs', 'values')]), filters)).toEqual([
      { column: 'attrs', target: 'keys' },
    ]);
    expect(unindexedFilters(schema([index('tags', 'values'), index('attrs', 'keys')]), filters)).toEqual([]);
    expect(
      unindexedFilters(schema([index('attrs', 'entries')]), [{ column: 'attrs', operator: 'map_entry_eq', mapKey: 'k', value: 'v' }]),
    ).toEqual([]);
  });

  it('wants a FULL index for equality on a frozen collection', () => {
    expect(unindexedFilters(schema(), [eq('frozen_tags')])).toEqual([{ column: 'frozen_tags', target: 'full' }]);
    expect(unindexedFilters(schema([index('frozen_tags', 'full')]), [eq('frozen_tags')])).toEqual([]);
  });

  it('ignores a filter on a column the table does not have', () => {
    expect(unindexedFilters(schema(), [eq('gone')])).toEqual([]);
  });
});
