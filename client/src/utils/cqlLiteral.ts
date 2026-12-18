import { isCqlReservedWord, mapKeyValueTypes, parseCqlType, rootCqlType } from '@kassandra/shared';
import type { CqlTypeNode, FilterCondition, UdtDefinition } from '@kassandra/shared';

const NUMERIC_TYPES = new Set([
  'tinyint',
  'smallint',
  'int',
  'bigint',
  'varint',
  'counter',
  'float',
  'double',
  'decimal',
]);

function unwrapFrozen(cqlType: string): string {
  if (cqlType.startsWith('frozen<') && cqlType.endsWith('>')) {
    return cqlType.slice('frozen<'.length, -1);
  }
  return cqlType;
}

function quoteCqlString(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

function safeJsonParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/** Render an already-parsed JSON value (string/number/boolean/array/object) as a CQL literal. */
function jsonValueToCqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return quoteCqlString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map(jsonValueToCqlLiteral).join(', ')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    return `{${entries
      .map(([k, v]) => `${quoteCqlString(k)}: ${jsonValueToCqlLiteral(v)}`)
      .join(', ')}}`;
  }
  return String(value);
}

/** A value of a native type as a CQL literal. */
function scalarLiteral(value: unknown, root: string): string {
  if (root === 'boolean') {
    if (typeof value === 'boolean') return value ? 'true' : 'false';
    return String(value).toLowerCase() === 'true' ? 'true' : 'false';
  }
  if (NUMERIC_TYPES.has(root)) return String(value);
  if (root === 'uuid' || root === 'timeuuid') return String(value);
  if (root === 'blob') return `0x${String(value).replace(/^0x/i, '')}`;
  // text, varchar, ascii, inet, date, time, timestamp, duration, and any
  // unrecognized type: quoted string literal.
  return quoteCqlString(typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value));
}

/**
 * A decoded value (as the server sends a row, or as the form's JSON holds
 * it) of type `node` as a CQL literal: `[a, b]` for a list, `{a, b}` for a
 * set, `{k: v}` for a map, `(a, b)` for a tuple and `{field: v}` for a UDT
 * (field names quoted when needed), each part written for its own type.
 */
function nodeLiteral(node: CqlTypeNode, value: unknown): string {
  if (value === null || value === undefined) return 'null';
  switch (node.kind) {
    case 'primitive':
      return scalarLiteral(value, node.name);
    case 'list':
    case 'set': {
      const items = (Array.isArray(value) ? value : [value]).map((v) => nodeLiteral(node.element, v)).join(', ');
      return node.kind === 'list' ? `[${items}]` : `{${items}}`;
    }
    case 'map': {
      if (typeof value !== 'object' || Array.isArray(value)) return jsonValueToCqlLiteral(value);
      const entries = Object.entries(value as Record<string, unknown>).map(
        // JSON keys are strings; a key of a structured type is written from its JSON.
        ([k, v]) => `${nodeLiteral(node.key, node.key.kind === 'primitive' ? k : (safeJsonParse(k) ?? k))}: ${nodeLiteral(node.value, v)}`,
      );
      return `{${entries.join(', ')}}`;
    }
    case 'tuple': {
      const items = Array.isArray(value) ? value : [value];
      return `(${node.elements.map((e, i) => nodeLiteral(e, items[i])).join(', ')})`;
    }
    case 'udt': {
      if (typeof value !== 'object' || Array.isArray(value)) return jsonValueToCqlLiteral(value);
      const obj = value as Record<string, unknown>;
      const fields = node.fields
        .filter((f) => f.name in obj)
        .map((f) => `${cqlIdent(f.name)}: ${nodeLiteral(f.type, obj[f.name])}`);
      return `{${fields.join(', ')}}`;
    }
    case 'unknown':
      // A type Kassandra can't resolve: an object is most likely a UDT, an array a list or vector.
      if (Array.isArray(value)) return `[${value.map((v) => nodeLiteral(node, v)).join(', ')}]`;
      if (typeof value === 'object') {
        return `{${Object.entries(value as Record<string, unknown>)
          .map(([k, v]) => `${cqlIdent(k)}: ${nodeLiteral(node, v)}`)
          .join(', ')}}`;
      }
      return jsonValueToCqlLiteral(value);
  }
}

/**
 * Render a column value (either a raw form string or an already-typed value
 * from a fetched row) as a CQL literal, based on the column's CQL type.
 * Collections, tuples and UDTs (given as JSON text or decoded) are written
 * from the type tree; `types` (the keyspace's UDTs) resolves UDT names, and a
 * UDT it doesn't define is written from its JSON.
 */
export function valueToCqlLiteral(value: unknown, cqlType: string, types: readonly UdtDefinition[] = []): string {
  if (value === null || value === undefined) return 'null';
  const node = parseCqlType(cqlType, types);
  if (node.kind === 'primitive') return scalarLiteral(value, node.name);
  if (typeof value !== 'string') return nodeLiteral(node, value);
  const parsed = safeJsonParse(value);
  // Text that isn't JSON (or JSON text for a type Kassandra can't resolve): a quoted string, as before.
  if (parsed === undefined || (node.kind === 'unknown' && typeof parsed !== 'object')) return quoteCqlString(value);
  return nodeLiteral(node, parsed);
}

interface ColumnLike {
  name: string;
  cql_type: string;
  kind?: string;
}

/** CQL functions that generate a value server-side; used for empty uuid/timeuuid primary-key columns. */
const UUID_GENERATOR_FN: Record<string, string> = {
  uuid: 'uuid()',
  timeuuid: 'now()',
};

function isPrimaryKeyKind(kind: string | undefined): boolean {
  return kind === 'partition_key' || kind === 'clustering';
}

/**
 * Build `INSERT INTO ks.table (...) VALUES (...);` from raw form values.
 * Empty/unset columns are skipped, except empty uuid/timeuuid primary-key
 * columns, which default to the CQL `uuid()`/`now()` generator functions
 * rather than being omitted (an insert can't leave a key column unset).
 */
export function buildInsertCql(
  keyspace: string,
  tableName: string,
  columns: ColumnLike[],
  values: Record<string, string>,
  types: readonly UdtDefinition[] = [],
): string {
  const entries = columns.filter((col) => {
    const v = values[col.name];
    if (v !== undefined && v !== '') return true;
    return isPrimaryKeyKind(col.kind) && UUID_GENERATOR_FN[rootCqlType(unwrapFrozen(col.cql_type))] !== undefined;
  });
  const colList = entries.map((col) => col.name).join(', ');
  const valList = entries
    .map((col) => {
      const v = values[col.name];
      if (v === undefined || v === '') {
        return UUID_GENERATOR_FN[rootCqlType(unwrapFrozen(col.cql_type))];
      }
      return valueToCqlLiteral(v, col.cql_type, types);
    })
    .join(', ');
  return `INSERT INTO ${keyspace}.${tableName} (${colList})\nVALUES (${valList});`;
}

export interface UpdateCqlOptions {
  /** The keyspace's UDTs, to write UDT values. */
  types?: readonly UdtDefinition[];
  /**
   * Fields of non-frozen UDT columns to set one by one (`SET addr.street = ...`),
   * leaving the other fields as they are: column → field → decoded value.
   */
  fieldUpdates?: Record<string, Record<string, unknown>>;
}

/** Build `UPDATE ks.table SET ... WHERE ...;` (plus a `DELETE` for removed
 * map entries, if any) from typed key values, raw scalar update strings,
 * per-map-column key diffs and per-field UDT updates.
 */
export function buildUpdateCql(
  keyspace: string,
  tableName: string,
  columns: ColumnLike[],
  keys: Record<string, unknown>,
  updates: Record<string, unknown>,
  mapDiffs: Record<string, { set: Record<string, string>; deleted: string[] }> = {},
  { types = [], fieldUpdates = {} }: UpdateCqlOptions = {},
): string {
  const typeOf = (name: string) => columns.find((c) => c.name === name)?.cql_type ?? 'text';
  const whereClause = Object.entries(keys)
    .map(([name, v]) => `${name} = ${valueToCqlLiteral(v, typeOf(name), types)}`)
    .join(' AND ');

  const setParts = Object.entries(updates).map(
    ([name, v]) => `${name} = ${valueToCqlLiteral(v, typeOf(name), types)}`,
  );
  for (const [name, fields] of Object.entries(fieldUpdates)) {
    const node = parseCqlType(typeOf(name), types);
    if (node.kind !== 'udt') continue;
    for (const [field, v] of Object.entries(fields)) {
      const type = node.fields.find((f) => f.name === field)?.type;
      if (type) setParts.push(`${name}.${cqlIdent(field)} = ${nodeLiteral(type, v)}`);
    }
  }
  const deleteTargets: string[] = [];

  for (const [name, diff] of Object.entries(mapDiffs)) {
    const kv = mapKeyValueTypes(typeOf(name)) ?? { keyType: 'text', valueType: 'text' };
    const setEntries = Object.entries(diff.set);
    if (setEntries.length > 0) {
      const literalEntries = setEntries
        .map(([k, v]) => `${valueToCqlLiteral(k, kv.keyType, types)}: ${valueToCqlLiteral(v, kv.valueType, types)}`)
        .join(', ');
      // Merge only the changed/added keys; leaves other entries untouched.
      setParts.push(`${name} = ${name} + {${literalEntries}}`);
    }
    for (const k of diff.deleted) {
      deleteTargets.push(`${name}[${valueToCqlLiteral(k, kv.keyType, types)}]`);
    }
  }

  const statements: string[] = [];
  if (setParts.length > 0) {
    statements.push(`UPDATE ${keyspace}.${tableName}\nSET ${setParts.join(', ')}\nWHERE ${whereClause};`);
  }
  if (deleteTargets.length > 0) {
    statements.push(`DELETE ${deleteTargets.join(', ')}\nFROM ${keyspace}.${tableName}\nWHERE ${whereClause};`);
  }
  return statements.join('\n\n');
}

/** The identifier as CQL needs it: bare when that is the same name, otherwise double-quoted. */
function cqlIdent(name: string): string {
  return /^[a-z][a-z0-9_]*$/.test(name) && !isCqlReservedWord(name)
    ? name
    : `"${name.replace(/"/g, '""')}"`;
}

/** `text` for `list<text>` / `frozen<set<text>>`; the type itself when it is not a list or set. */
function collectionElementType(cqlType: string): string {
  const inner = unwrapFrozen(cqlType.trim());
  const root = rootCqlType(inner);
  if (root !== 'list' && root !== 'set') return cqlType;
  return inner.slice(inner.indexOf('<') + 1, inner.lastIndexOf('>')).trim();
}

/** A whole-column literal; CQL sets are written with braces, lists with brackets. */
function columnLiteral(value: string, cqlType: string): string {
  const literal = valueToCqlLiteral(value, cqlType);
  if (rootCqlType(unwrapFrozen(cqlType)) === 'set' && literal.startsWith('[') && literal.endsWith(']')) {
    return `{${literal.slice(1, -1)}}`;
  }
  return literal;
}

/**
 * The CQL equivalent of the data grid's filters: the same predicates the
 * server runs, with the values written as literals (the server binds them as
 * parameters), and `ALLOW FILTERING` whenever there is a filter, as the
 * server adds. Filters on columns the table does not have are left out.
 */
export function buildFilterSelectCql(
  keyspace: string,
  tableName: string,
  columns: ColumnLike[],
  filters: FilterCondition[],
): string {
  const table = `${cqlIdent(keyspace)}.${cqlIdent(tableName)}`;
  const predicates: string[] = [];
  for (const filter of filters) {
    const col = columns.find((c) => c.name === filter.column);
    if (!col) continue;
    const ident = cqlIdent(col.name);
    const kv = mapKeyValueTypes(col.cql_type);
    switch (filter.operator) {
      case 'eq':
        predicates.push(`${ident} = ${columnLiteral(filter.value, col.cql_type)}`);
        break;
      case 'contains':
        predicates.push(
          `${ident} CONTAINS ${valueToCqlLiteral(filter.value, kv?.valueType ?? collectionElementType(col.cql_type))}`,
        );
        break;
      case 'contains_key':
        predicates.push(`${ident} CONTAINS KEY ${valueToCqlLiteral(filter.value, kv?.keyType ?? 'text')}`);
        break;
      case 'map_entry_eq':
        predicates.push(
          `${ident}[${valueToCqlLiteral(filter.mapKey ?? '', kv?.keyType ?? 'text')}] = ${valueToCqlLiteral(filter.value, kv?.valueType ?? 'text')}`,
        );
        break;
    }
  }
  if (predicates.length === 0) return `SELECT * FROM ${table};`;
  return `SELECT * FROM ${table}\nWHERE ${predicates.join('\n  AND ')}\nALLOW FILTERING;`;
}
