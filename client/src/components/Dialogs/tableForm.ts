/**
 * The pieces of the table forms shared by the create and alter table dialogs:
 * the column type pickers (base type, element / key and value types, frozen)
 * and the compaction and compression choices.
 */
import type { DropdownOption } from '../OptionDropdown.js';

const SCALARS: [string, string][] = [
  ['text', 'UTF-8 string'],
  ['int', '32-bit signed integer'],
  ['bigint', '64-bit signed integer'],
  ['smallint', '16-bit signed integer'],
  ['tinyint', '8-bit signed integer'],
  ['varint', 'Arbitrary-precision integer'],
  ['decimal', 'Variable-precision decimal'],
  ['double', '64-bit floating point'],
  ['float', '32-bit floating point'],
  ['boolean', 'true or false'],
  ['uuid', 'Type 1 or 4 UUID'],
  ['timeuuid', 'Type 1 UUID, sortable by time'],
  ['timestamp', 'Date and time, millisecond precision'],
  ['date', 'Calendar date'],
  ['time', 'Time of day, nanosecond precision'],
  ['duration', 'Months, days and nanoseconds'],
  ['inet', 'IPv4 or IPv6 address'],
  ['blob', 'Arbitrary bytes'],
  ['ascii', 'ASCII string'],
  ['counter', 'Distributed counter (counter tables only)'],
];
export const TYPE_OPTIONS: DropdownOption<string>[] = [
  ...SCALARS.map(([value, helperText]) => ({ value, label: value, helperText })),
  { value: 'list', label: 'list', helperText: 'Ordered collection, duplicates allowed' },
  { value: 'set', label: 'set', helperText: 'Unordered collection of unique values' },
  { value: 'map', label: 'map', helperText: 'Key/value pairs' },
];
// Element types allowed inside collections (counter is not).
export const ELEM_OPTIONS = TYPE_OPTIONS.filter(
  (o) => !['counter', 'list', 'set', 'map'].includes(o.value),
);

export const NO_OPTION = 'default';
export const COMPACTION_OPTIONS: DropdownOption<string>[] = [
  { value: NO_OPTION, label: 'Default', helperText: 'Server default (SizeTieredCompactionStrategy)' },
  { value: 'SizeTieredCompactionStrategy', label: 'SizeTiered', helperText: 'Write-heavy workloads' },
  { value: 'LeveledCompactionStrategy', label: 'Leveled', helperText: 'Read-heavy workloads, more I/O' },
  { value: 'TimeWindowCompactionStrategy', label: 'TimeWindow', helperText: 'Time series with TTL' },
];
export const COMPRESSION_OPTIONS: DropdownOption<string>[] = [
  { value: NO_OPTION, label: 'Default', helperText: 'Server default (LZ4)' },
  { value: 'LZ4Compressor', label: 'LZ4', helperText: 'Fast, moderate ratio' },
  { value: 'SnappyCompressor', label: 'Snappy', helperText: 'Fast, similar to LZ4' },
  { value: 'DeflateCompressor', label: 'Deflate', helperText: 'Best ratio, slower' },
  { value: 'none', label: 'None', helperText: 'Disable compression' },
];

export const inputClass =
  'w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20';

/** A column's type as picked: a base type, and for collections their element (key and value) types. */
export interface ColumnTypeFields {
  base: string;
  /** Element type for list/set, key type for map. */
  elem: string;
  /** Value type for map. */
  value: string;
  frozen: boolean;
}

/** The CQL type of the picked fields, e.g. `frozen<map<text, int>>`. */
export function columnType(r: ColumnTypeFields): string {
  let t = r.base;
  if (r.base === 'list' || r.base === 'set') t = `${r.base}<${r.elem}>`;
  if (r.base === 'map') t = `map<${r.elem}, ${r.value}>`;
  return r.frozen && t !== r.base ? `frozen<${t}>` : t;
}

export const isCollectionBase = (base: string): boolean => base === 'list' || base === 'set' || base === 'map';
