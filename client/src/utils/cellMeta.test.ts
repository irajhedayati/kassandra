import { describe, expect, it } from 'vitest';
import type { ColumnInfo, Row, RowMeta } from '@kassandra/shared';
import {
  cellMetaTitle,
  formatTtl,
  formatWritetime,
  rowKeyOf,
  withMetaColumns,
  writetimeMillis,
} from './cellMeta.js';

// Built from local time parts, so the expectations hold in any time zone.
const written = new Date(2026, 11, 7, 14, 3, 5, 123);
const micros = String(BigInt(written.getTime()) * 1000n + 456n);

describe('formatWritetime', () => {
  it('shows local time with millisecond precision', () => {
    expect(formatWritetime(micros)).toBe('2026-12-07 14:03:05.123');
  });

  it('leaves a value that is not a number of microseconds unchanged', () => {
    expect(formatWritetime('soon')).toBe('soon');
    expect(writetimeMillis('12.5')).toBeNull();
  });
});

describe('formatTtl', () => {
  it('shows the two largest units', () => {
    expect(formatTtl(2 * 3600 + 14 * 60 + 9)).toBe('2h 14m');
    expect(formatTtl(3 * 86400 + 4 * 3600 + 5)).toBe('3d 4h');
    expect(formatTtl(61)).toBe('1m 1s');
    expect(formatTtl(42)).toBe('42s');
  });

  it('drops a zero second unit', () => {
    expect(formatTtl(3600)).toBe('1h');
    expect(formatTtl(86400 + 30)).toBe('1d');
  });

  it('shows none without a TTL, and 0s when it is about to expire', () => {
    expect(formatTtl(null)).toBe('none');
    expect(formatTtl(0)).toBe('0s');
  });
});

describe('cellMetaTitle', () => {
  it('gives the exact write time and TTL', () => {
    expect(cellMetaTitle({ ttl: 8049, writetime: micros })).toBe(
      `Write time: 2026-12-07 14:03:05.123 (${micros} µs since the epoch)\nTTL: 2h 14m (8049 s)`,
    );
    expect(cellMetaTitle({ ttl: null, writetime: null })).toBe('Write time: none\nTTL: none');
  });
});

const columns: ColumnInfo[] = [
  { name: 'k', cql_type: 'int', kind: 'partition_key', position: 0, clustering_order: 'ASC' },
  { name: 'c', cql_type: 'int', kind: 'clustering', position: 0, clustering_order: 'ASC' },
  { name: 'v', cql_type: 'text', kind: 'regular', position: -1, clustering_order: 'ASC' },
];

describe('rowKeyOf', () => {
  it('identifies a row by its primary key only', () => {
    expect(rowKeyOf(columns, { k: 1, c: 2, v: 'a' })).toBe('[1,2]');
    expect(rowKeyOf(columns, { k: 1, c: 2, v: 'b' })).toBe(rowKeyOf(columns, { k: 1, c: 2, v: 'a' }));
  });
});

describe('withMetaColumns', () => {
  it('adds <column>.ttl and <column>.writetime after each column with metadata', () => {
    const rows: Row[] = [
      { k: 1, c: 1, v: 'a' },
      { k: 1, c: 2, v: null },
    ];
    const meta: RowMeta[] = [{ v: { ttl: 60, writetime: micros } }, { v: { ttl: null, writetime: null } }];

    const out = withMetaColumns(['k', 'c', 'v'], rows, new Set(['v']), (row) => meta[rows.indexOf(row)]);

    expect(out.columns).toEqual(['k', 'c', 'v', 'v.ttl', 'v.writetime']);
    expect(out.rows).toEqual([
      { k: 1, c: 1, v: 'a', 'v.ttl': 60, 'v.writetime': micros },
      { k: 1, c: 2, v: null, 'v.ttl': null, 'v.writetime': null },
    ]);
  });

  it('leaves the metadata columns empty for a row without metadata', () => {
    const out = withMetaColumns(['k', 'v'], [{ k: 1, v: 'a' }], new Set(['v']), () => undefined);
    expect(out.rows).toEqual([{ k: 1, v: 'a', 'v.ttl': null, 'v.writetime': null }]);
  });
});
