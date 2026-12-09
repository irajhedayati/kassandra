/**
 * TTL and write time of data browser cells (the `meta` the server returns
 * beside the rows when the TTL / write time toggle is on).
 */
import type { CellMeta, ColumnInfo, Row, RowMeta } from '@kassandra/shared';

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** Milliseconds since the epoch for a write time in microseconds, or null if it isn't one. */
export function writetimeMillis(micros: string): number | null {
  if (!/^-?\d+$/.test(micros)) return null;
  return Number(BigInt(micros) / 1000n);
}

/** A write time (microseconds since the epoch) in local time: `2026-12-07 14:03:05.123`. */
export function formatWritetime(micros: string): string {
  const ms = writetimeMillis(micros);
  if (ms === null) return micros;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return micros;
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
  );
}

const TTL_UNITS: [string, number][] = [
  ['d', 24 * 60 * 60],
  ['h', 60 * 60],
  ['m', 60],
  ['s', 1],
];

/** Remaining TTL in its two largest units (`2h 14m`, `3d 4h`, `42s`), or `none`. */
export function formatTtl(seconds: number | null): string {
  if (seconds === null) return 'none';
  let rest = Math.max(0, Math.floor(seconds));
  const parts: string[] = [];
  for (const [unit, size] of TTL_UNITS) {
    const n = Math.floor(rest / size);
    rest -= n * size;
    if (n > 0 || (parts.length > 0 && parts.length < 2)) parts.push(`${n}${unit}`);
    if (parts.length === 2) break;
  }
  // `1h 0m` reads worse than `1h`.
  const trimmed = parts.length === 2 && parts[1]!.startsWith('0') ? [parts[0]!] : parts;
  return trimmed.length > 0 ? trimmed.join(' ') : '0s';
}

/** The tooltip of a cell's TTL / write time: the exact values. */
export function cellMetaTitle(meta: CellMeta): string {
  const written =
    meta.writetime === null
      ? 'Write time: none'
      : `Write time: ${formatWritetime(meta.writetime)} (${meta.writetime} µs since the epoch)`;
  const ttl = meta.ttl === null ? 'TTL: none' : `TTL: ${formatTtl(meta.ttl)} (${meta.ttl} s)`;
  return `${written}\n${ttl}`;
}

/** Identifies a row of a page by its primary key, to find its `meta`. */
export function rowKeyOf(columns: ColumnInfo[], row: Row): string {
  return JSON.stringify(
    columns
      .filter((c) => c.kind === 'partition_key' || c.kind === 'clustering')
      .map((c) => row[c.name] ?? null),
  );
}

/**
 * The columns and rows to copy with the toggle on: `<column>.ttl` (seconds) and
 * `<column>.writetime` (microseconds since the epoch) after each column in
 * `withMeta`, empty for a cell that has none.
 */
export function withMetaColumns(
  columns: string[],
  rows: Row[],
  withMeta: ReadonlySet<string>,
  metaOf: (row: Row) => RowMeta | undefined,
): { columns: string[]; rows: Row[] } {
  const out = columns.flatMap((c) => (withMeta.has(c) ? [c, `${c}.ttl`, `${c}.writetime`] : [c]));
  return {
    columns: out,
    rows: rows.map((row) => {
      const meta = metaOf(row);
      const copy: Row = {};
      for (const c of columns) {
        copy[c] = row[c] ?? null;
        if (!withMeta.has(c)) continue;
        copy[`${c}.ttl`] = meta?.[c]?.ttl ?? null;
        copy[`${c}.writetime`] = meta?.[c]?.writetime ?? null;
      }
      return copy;
    }),
  };
}
