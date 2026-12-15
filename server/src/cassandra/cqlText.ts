/**
 * CQL text for the statements rebuilt from system_schema (describe.ts,
 * schemaObjects.ts): identifiers quoted only when needed and option values as
 * CQL literals, laid out like `cqlsh DESCRIBE`.
 *
 * Values are taken as the driver returns them (maps as Map or plain objects,
 * blobs as Buffer).
 */

/**
 * Reserved CQL keywords (Cassandra 3 to 5): names that are one must be quoted.
 * Quoting a name that doesn't need it is harmless, so the list errs on the
 * side of including words.
 */
const RESERVED = new Set([
  'add', 'allow', 'alter', 'and', 'apply', 'asc', 'authorize', 'batch', 'begin', 'between', 'by',
  'columnfamily', 'create', 'default', 'delete', 'desc', 'describe', 'drop', 'entries', 'execute',
  'for', 'from', 'full', 'grant', 'if', 'in', 'index', 'infinity', 'insert', 'into', 'is',
  'keyspace', 'limit', 'materialized', 'mbean', 'mbeans', 'modify', 'nan', 'norecursive', 'not',
  'null', 'of', 'on', 'or', 'order', 'primary', 'rename', 'replace', 'restrict', 'revoke', 'schema',
  'select', 'set', 'table', 'to', 'token', 'truncate', 'unlogged', 'unrestrict', 'unset', 'update',
  'use', 'using', 'view', 'where', 'with',
]);

/** A CQL identifier, double-quoted only when it isn't a plain lower-case, non-reserved name. */
export function cqlIdentifier(name: string): string {
  if (/^[a-z][a-z0-9_]*$/.test(name) && !RESERVED.has(name)) return name;
  return `"${name.replace(/"/g, '""')}"`;
}

/** `keyspace.name`, each part quoted when needed. */
export function qualifiedName(keyspace: string, name: string): string {
  return `${cqlIdentifier(keyspace)}.${cqlIdentifier(name)}`;
}

/** An identifier as CQL writes it (`v`, `"Name"`) back to the name itself. */
export function unquoteIdentifier(cql: string): string {
  return cql.length >= 2 && cql.startsWith('"') && cql.endsWith('"') ? cql.slice(1, -1).replace(/""/g, '"') : cql;
}

export const quoteString = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/** Options Cassandra stores as doubles; shown with a decimal point, as cqlsh does. */
const DOUBLE_OPTIONS = new Set([
  'bloom_filter_fp_chance',
  'crc_check_chance',
  'dclocal_read_repair_chance',
  'read_repair_chance',
]);

export function entriesOf(value: unknown): [string, unknown][] | null {
  if (value instanceof Map) return [...value.entries()].map(([k, v]) => [String(k), v]);
  if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value)) {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) return Object.entries(value);
  }
  return null;
}

/** A CQL literal for a table/keyspace option value. */
export function cqlLiteral(value: unknown, double = false): string {
  if (typeof value === 'string') return quoteString(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return double && Number.isInteger(value) ? value.toFixed(1) : String(value);
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex')}`;
  const entries = entriesOf(value);
  if (entries) return `{${entries.map(([k, v]) => `${quoteString(k)}: ${cqlLiteral(v)}`).join(', ')}}`;
  // Driver numeric types (Long, BigDecimal, ...) print as their CQL literal.
  return String(value);
}

/**
 * The `name = value` options of a system_schema.tables (or .views) row, by
 * name, leaving out the columns in `skip` and null values.
 */
export function optionClauses(options: Record<string, unknown>, skip: ReadonlySet<string>): string[] {
  const clauses: string[] = [];
  for (const name of Object.keys(options).sort()) {
    const value = options[name];
    if (skip.has(name) || value === null || value === undefined) continue;
    clauses.push(`${name} = ${cqlLiteral(value, DOUBLE_OPTIONS.has(name))}`);
  }
  return clauses;
}
