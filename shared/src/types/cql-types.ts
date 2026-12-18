/**
 * Type mapping from CQL types to widget kinds and JS primitive types.
 * Mirrors legacy/src/utils/type_mapping.py.
 *
 * The frontend uses `widget` to pick the field component;
 * the server uses `js_type` to coerce values before binding to the driver.
 */
import type { ColumnInfo } from './schema.js';

export type WidgetKind =
  | 'text'
  | 'textarea'
  | 'number_int'
  | 'number_float'
  | 'checkbox'
  | 'date'
  | 'time'
  | 'datetime'
  | 'uuid'
  | 'json'
  | 'list'
  | 'set'
  | 'map'
  | 'blob_hex'
  | 'inet'
  | 'duration';

export interface CqlTypeInfo {
  /** Widget the client should render. */
  widget: WidgetKind;
  /** Optional placeholder/help text. */
  placeholder?: string;
  /** Whether values come over the wire as JSON-serialized strings. */
  json_encoded?: boolean;
}

export const CQL_TYPE_INFO: Record<string, CqlTypeInfo> = {
  ascii: { widget: 'text' },
  text: { widget: 'textarea' },
  varchar: { widget: 'textarea' },

  tinyint: { widget: 'number_int' },
  smallint: { widget: 'number_int' },
  int: { widget: 'number_int' },
  bigint: { widget: 'number_int' },
  varint: { widget: 'number_int' },
  counter: { widget: 'number_int' },

  float: { widget: 'number_float' },
  double: { widget: 'number_float' },
  decimal: { widget: 'text' },

  boolean: { widget: 'checkbox' },

  uuid: { widget: 'uuid', placeholder: 'UUID (auto-generated if empty)' },
  timeuuid: { widget: 'uuid', placeholder: 'TIMEUUID (auto-generated if empty)' },

  date: { widget: 'date' },
  time: { widget: 'time' },
  timestamp: { widget: 'datetime' },
  duration: { widget: 'duration', placeholder: 'e.g. 12h30m' },

  blob: { widget: 'blob_hex', placeholder: 'Hex string' },
  inet: { widget: 'inet', placeholder: 'IP address' },

  // Collection placeholders; used when no parametric type is available.
  list: { widget: 'list', json_encoded: true, placeholder: 'JSON array' },
  set: { widget: 'set', json_encoded: true, placeholder: 'JSON array' },
  map: { widget: 'map', json_encoded: true, placeholder: 'JSON object' },
  tuple: { widget: 'list', json_encoded: true, placeholder: 'JSON array' },
  frozen: { widget: 'json', json_encoded: true, placeholder: 'JSON' },
};

/**
 * Strip a parametric CQL type to its outer name.
 *   "list<text>"          → "list"
 *   "map<text, int>"      → "map"
 *   "frozen<map<...>>"    → "frozen"
 *   "text"                → "text"
 */
export function rootCqlType(cqlType: string): string {
  const lt = cqlType.indexOf('<');
  return (lt === -1 ? cqlType : cqlType.slice(0, lt)).trim().toLowerCase();
}

export function getTypeInfo(cqlType: string): CqlTypeInfo {
  const root = rootCqlType(cqlType);
  return CQL_TYPE_INFO[root] ?? { widget: 'text' };
}

/**
 * Extract the key/value type parameters from a `map<K, V>` (optionally
 * `frozen<map<K, V>>`) CQL type string. Returns null for non-map types or
 * malformed generics.
 *   "map<text, text>"         → { keyType: "text", valueType: "text" }
 *   "frozen<map<text, int>>"  → { keyType: "text", valueType: "int" }
 */
export function mapKeyValueTypes(
  cqlType: string,
): { keyType: string; valueType: string } | null {
  const inner = cqlType.startsWith('frozen<') && cqlType.endsWith('>')
    ? cqlType.slice('frozen<'.length, -1)
    : cqlType;
  if (rootCqlType(inner) !== 'map') return null;
  const lt = inner.indexOf('<');
  const gt = inner.lastIndexOf('>');
  if (lt === -1 || gt === -1 || gt < lt) return null;
  const params = inner.slice(lt + 1, gt);
  const comma = params.indexOf(',');
  if (comma === -1) return null;
  return {
    keyType: params.slice(0, comma).trim(),
    valueType: params.slice(comma + 1).trim(),
  };
}

const STRING_LIKE_TYPES = new Set(['text', 'varchar', 'ascii']);

/** True when both the key and value of a map<K, V> are string-like CQL types. */
export function isStringStringMap(cqlType: string): boolean {
  const kv = mapKeyValueTypes(cqlType);
  if (!kv) return false;
  return STRING_LIKE_TYPES.has(kv.keyType.toLowerCase()) && STRING_LIKE_TYPES.has(kv.valueType.toLowerCase());
}

const SCALAR_LIST_WIDGETS = new Set<WidgetKind>([
  'text', 'textarea', 'number_int', 'number_float', 'checkbox',
  'date', 'time', 'datetime', 'uuid', 'blob_hex', 'inet', 'duration',
]);

/**
 * Element type of a `list<T>` (optionally `frozen<list<T>>`) when T is a
 * primitive CQL type; null for non-lists, sets, tuples and lists of
 * collections / UDTs.
 *   "list<text>"          → "text"
 *   "frozen<list<int>>"   → "int"
 *   "list<list<int>>"     → null
 */
export function primitiveListElementType(cqlType: string): string | null {
  const t = cqlType.trim();
  const inner = t.toLowerCase().startsWith('frozen<') && t.endsWith('>') ? t.slice('frozen<'.length, -1).trim() : t;
  if (rootCqlType(inner) !== 'list') return null;
  const lt = inner.indexOf('<');
  const gt = inner.lastIndexOf('>');
  if (lt === -1 || gt < lt) return null;
  const elem = inner.slice(lt + 1, gt).trim();
  if (elem.includes('<')) return null;
  const info = CQL_TYPE_INFO[elem.toLowerCase()];
  return info && SCALAR_LIST_WIDGETS.has(info.widget) ? elem : null;
}

/** True when `cqlType` is text/varchar/ascii, or a list of one of them (enum-capable). */
export function isTextLikeOrTextList(cqlType: string): boolean {
  const t = cqlType.trim().toLowerCase();
  if (STRING_LIKE_TYPES.has(t)) return true;
  const elem = primitiveListElementType(cqlType);
  return elem !== null && STRING_LIKE_TYPES.has(elem.toLowerCase());
}

/** Native CQL types whose values are a single cell (so TTL/WRITETIME apply). */
const SINGLE_CELL_NATIVE_TYPES = new Set([
  'ascii', 'bigint', 'blob', 'boolean', 'date', 'decimal', 'double', 'duration', 'float',
  'inet', 'int', 'smallint', 'text', 'time', 'timestamp', 'timeuuid', 'tinyint', 'uuid',
  'varchar', 'varint',
]);

/**
 * True when Cassandra accepts `TTL(col)` / `WRITETIME(col)` for the column:
 * a regular or static column holding a single cell. Key columns have neither;
 * counters and multi-cell values (non-frozen list/set/map and non-frozen UDTs,
 * which appear as a bare type name) are rejected.
 */
export function supportsTtlWritetime(column: Pick<ColumnInfo, 'kind' | 'cql_type'>): boolean {
  if (column.kind !== 'regular' && column.kind !== 'static') return false;
  const root = rootCqlType(column.cql_type);
  return (
    SINGLE_CELL_NATIVE_TYPES.has(root) ||
    root === 'frozen' ||
    root === 'tuple' ||
    root === 'vector'
  );
}

// ---------------------------------------------------------------------------
// Type trees

/** CQL's native (single value) types. */
const NATIVE_TYPES = new Set([
  'ascii', 'bigint', 'blob', 'boolean', 'counter', 'date', 'decimal', 'double', 'duration', 'float',
  'inet', 'int', 'smallint', 'text', 'time', 'timestamp', 'timeuuid', 'tinyint', 'uuid', 'varchar', 'varint',
]);

/**
 * A CQL type as a tree the forms can walk. `frozen` says the value is stored
 * (and replaced) as a whole: declared `frozen<...>`, or a tuple, which always
 * is. A non-frozen UDT at the top of a column can have single fields updated;
 * collections and UDTs nested in a collection are frozen in valid schemas.
 *
 * `unknown` is what the forms edit as JSON: a UDT name not among the
 * keyspace's types, a type they have no editor for (`vector`, a custom type),
 * or a string that doesn't parse; `reason` says which.
 */
export type CqlTypeNode =
  | { kind: 'primitive'; name: string; frozen: boolean }
  | { kind: 'list' | 'set'; element: CqlTypeNode; frozen: boolean }
  | { kind: 'map'; key: CqlTypeNode; value: CqlTypeNode; frozen: boolean }
  | { kind: 'tuple'; elements: CqlTypeNode[]; frozen: true }
  | {
      kind: 'udt';
      /** The type's name as stored (case kept when it was quoted). */
      name: string;
      /** The keyspace when the type was written `ks.name`. */
      keyspace: string | null;
      fields: { name: string; type: CqlTypeNode }[];
      frozen: boolean;
    }
  | { kind: 'unknown'; type: string; reason: string; frozen: boolean };

/** A user-defined type's definition, as `system_schema.types` gives it (UserTypeInfo has these). */
export interface UdtDefinition {
  keyspace: string;
  name: string;
  fields: { name: string; type: string }[];
}

type Token = { t: 'name'; value: string; quoted: boolean } | { t: 'punct'; value: '<' | '>' | ',' | '.' } | { t: 'other'; value: string };

function tokenize(type: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < type.length) {
    const c = type[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if (c === '<' || c === '>' || c === ',' || c === '.') {
      tokens.push({ t: 'punct', value: c });
      i++;
    } else if (c === '"') {
      let value = '';
      i++;
      for (;;) {
        if (i >= type.length) return null;
        if (type[i] === '"') {
          if (type[i + 1] === '"') {
            value += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += type[i++];
      }
      tokens.push({ t: 'name', value, quoted: true });
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(type.slice(i))!;
      tokens.push({ t: 'name', value: m[0], quoted: false });
      i += m[0].length;
    } else {
      // Digits (vector<float, 3>), quoted custom class names, anything else.
      const m = /^('(?:[^']|'')*'|[^\s<>,.]+)/.exec(type.slice(i))!;
      tokens.push({ t: 'other', value: m[0] });
      i += m[0].length;
    }
  }
  return tokens;
}

const MAX_DEPTH = 32;

class TypeParseError extends Error {}

/** Tokens written back as CQL, for the text of a type there is no editor for. */
function tokensToText(tokens: Token[]): string {
  return tokens
    .map((t) => (t.t === 'name' && t.quoted ? `"${t.value.replace(/"/g, '""')}"` : t.value))
    .join('')
    .replace(/,/g, ', ');
}

/**
 * Parse a CQL type string, e.g. `map<text, frozen<list<int>>>`,
 * `frozen<tuple<int, text>>` or `frozen<address>`, into a CqlTypeNode.
 * UDT names are looked up in `types` (the keyspace's user-defined types, see
 * `KeyspaceObjects.types`), including the UDTs nested in their fields; an
 * unquoted name matches case-insensitively, a quoted one exactly.
 */
export function parseCqlType(type: string, types: readonly UdtDefinition[] = []): CqlTypeNode {
  return parseAt(type, types, 0);
}

/** `parseCqlType` at a nesting depth: UDT fields go one level deeper, so a cycle of types stops at MAX_DEPTH. */
function parseAt(type: string, types: readonly UdtDefinition[], start: number): CqlTypeNode {
  const text = type.trim();
  const tokens = tokenize(type);
  if (!tokens || tokens.length === 0) return { kind: 'unknown', type: text, reason: `Can't read the type "${text}"`, frozen: false };
  let pos = 0;

  const isPunct = (tok: Token | undefined, value: string) => tok?.t === 'punct' && tok.value === value;
  const accept = (value: '<' | '>' | ',' | '.') => {
    if (!isPunct(tokens[pos], value)) return false;
    pos++;
    return true;
  };
  const expect = (value: '<' | '>' | ',') => {
    if (!accept(value)) throw new TypeParseError(`expected "${value}"`);
  };

  /** The type arguments `<a, b, ...>`. */
  const args = (depth: number): CqlTypeNode[] => {
    expect('<');
    const list = [parse(depth + 1)];
    while (accept(',')) list.push(parse(depth + 1));
    expect('>');
    return list;
  };

  const resolveUdt = (name: string, quoted: boolean, keyspace: string | null, depth: number): CqlTypeNode => {
    const same = (a: string, b: string) => (quoted ? a === b : a.toLowerCase() === b.toLowerCase());
    const def = types.find((t) => same(t.name, name) && (keyspace === null || t.keyspace === keyspace));
    const shown = `${keyspace ? `${keyspace}.` : ''}${name}`;
    if (!def) return { kind: 'unknown', type: shown, reason: `Unknown type "${shown}"`, frozen: false };
    return {
      kind: 'udt',
      name: def.name,
      keyspace,
      fields: def.fields.map((f) => ({ name: f.name, type: parseAt(f.type, types, depth + 1) })),
      frozen: false,
    };
  };

  function parse(depth: number): CqlTypeNode {
    if (depth > MAX_DEPTH) throw new TypeParseError('nested too deeply');
    const first = pos;
    const tok = tokens![pos++];
    if (!tok) throw new TypeParseError('a type is missing');
    if (tok.t !== 'name') throw new TypeParseError(`unexpected "${tok.value}"`);

    // A qualified UDT name: ks.name.
    if (accept('.')) {
      const name = tokens![pos++];
      if (name?.t !== 'name') throw new TypeParseError('expected a type name after "."');
      return resolveUdt(name.value, name.quoted, tok.value, depth);
    }

    const word = tok.quoted ? null : tok.value.toLowerCase();
    if (word === 'frozen') {
      const [inner, ...rest] = args(depth);
      if (!inner || rest.length > 0) throw new TypeParseError('frozen takes one type');
      return { ...inner, frozen: true } as CqlTypeNode;
    }
    if (word === 'list' || word === 'set') {
      const [element, ...rest] = args(depth);
      if (!element || rest.length > 0) throw new TypeParseError(`${word} takes one type`);
      return { kind: word, element, frozen: false };
    }
    if (word === 'map') {
      const [key, value, ...rest] = args(depth);
      if (!key || !value || rest.length > 0) throw new TypeParseError('map takes a key type and a value type');
      return { kind: 'map', key, value, frozen: false };
    }
    if (word === 'tuple') return { kind: 'tuple', elements: args(depth), frozen: true };
    if (isPunct(tokens![pos], '<')) {
      // vector<float, 3> and other parametric types: skip their arguments, there is no editor for them.
      let level = 0;
      do {
        const t = tokens![pos++];
        if (!t) throw new TypeParseError('"<" is not closed');
        if (isPunct(t, '<')) level++;
        if (isPunct(t, '>')) level--;
      } while (level > 0);
      return {
        kind: 'unknown',
        type: tokensToText(tokens!.slice(first, pos)),
        reason: `No editor for ${tok.value} types`,
        frozen: false,
      };
    }
    if (word !== null && NATIVE_TYPES.has(word)) return { kind: 'primitive', name: word, frozen: false };
    return resolveUdt(tok.value, tok.quoted, null, depth);
  }

  try {
    const node = parse(start);
    if (pos !== tokens.length) throw new TypeParseError(`unexpected "${tokensToText(tokens.slice(pos))}"`);
    return node;
  } catch (err) {
    if (err instanceof TypeParseError) {
      return { kind: 'unknown', type: text, reason: `Can't read the type "${text}": ${err.message}`, frozen: false };
    }
    throw err;
  }
}

/** A CqlTypeNode as a CQL type string, e.g. `frozen<map<text, frozen<address>>>`. */
export function cqlTypeToString(node: CqlTypeNode): string {
  const frozen = (s: string) => (node.frozen && node.kind !== 'tuple' ? `frozen<${s}>` : s);
  switch (node.kind) {
    case 'primitive':
      return frozen(node.name);
    case 'list':
    case 'set':
      return frozen(`${node.kind}<${cqlTypeToString(node.element)}>`);
    case 'map':
      return frozen(`map<${cqlTypeToString(node.key)}, ${cqlTypeToString(node.value)}>`);
    case 'tuple':
      return `tuple<${node.elements.map(cqlTypeToString).join(', ')}>`;
    case 'udt': {
      const quote = (n: string) => (/^[a-z][a-z0-9_]*$/.test(n) ? n : `"${n.replace(/"/g, '""')}"`);
      return frozen(`${node.keyspace ? `${quote(node.keyspace)}.` : ''}${quote(node.name)}`);
    }
    case 'unknown':
      return node.type;
  }
}
