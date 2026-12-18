import { describe, expect, it } from 'vitest';
import {
  cqlTypeToString,
  getTypeInfo,
  parseCqlType,
  isStringStringMap,
  isTextLikeOrTextList,
  mapKeyValueTypes,
  primitiveListElementType,
  rootCqlType,
  supportsTtlWritetime,
  type CqlTypeNode,
  type UdtDefinition,
} from './cql-types.js';

describe('rootCqlType', () => {
  it('returns the type unchanged when there are no generics', () => {
    expect(rootCqlType('text')).toBe('text');
  });

  it('strips generic parameters', () => {
    expect(rootCqlType('list<text>')).toBe('list');
    expect(rootCqlType('map<text, int>')).toBe('map');
  });

  it('handles frozen wrappers', () => {
    expect(rootCqlType('frozen<map<text, int>>')).toBe('frozen');
  });

  it('lowercases and trims the result', () => {
    expect(rootCqlType('  TEXT  ')).toBe('text');
    expect(rootCqlType('LIST<text>')).toBe('list');
  });
});

describe('getTypeInfo', () => {
  it('maps known root types to their widget', () => {
    expect(getTypeInfo('text').widget).toBe('textarea');
    expect(getTypeInfo('int').widget).toBe('number_int');
    expect(getTypeInfo('map<text, text>').widget).toBe('map');
  });

  it('falls back to a text widget for unknown types', () => {
    expect(getTypeInfo('some_udt')).toEqual({ widget: 'text' });
  });
});

describe('mapKeyValueTypes', () => {
  it('extracts key/value types from a map', () => {
    expect(mapKeyValueTypes('map<text, text>')).toEqual({
      keyType: 'text',
      valueType: 'text',
    });
  });

  it('unwraps a frozen map', () => {
    expect(mapKeyValueTypes('frozen<map<text, int>>')).toEqual({
      keyType: 'text',
      valueType: 'int',
    });
  });

  it('trims whitespace around parameters', () => {
    expect(mapKeyValueTypes('map<  text ,  bigint  >')).toEqual({
      keyType: 'text',
      valueType: 'bigint',
    });
  });

  it('returns null for non-map types', () => {
    expect(mapKeyValueTypes('list<text>')).toBeNull();
    expect(mapKeyValueTypes('text')).toBeNull();
  });

  it('returns null for malformed generics', () => {
    expect(mapKeyValueTypes('map<text>')).toBeNull();
  });
});

describe('isStringStringMap', () => {
  it('is true when both key and value are string-like', () => {
    expect(isStringStringMap('map<text, text>')).toBe(true);
    expect(isStringStringMap('map<varchar, ascii>')).toBe(true);
    expect(isStringStringMap('frozen<map<text, text>>')).toBe(true);
  });

  it('is false when either side is not string-like', () => {
    expect(isStringStringMap('map<text, int>')).toBe(false);
    expect(isStringStringMap('map<uuid, text>')).toBe(false);
  });

  it('is false for non-map types', () => {
    expect(isStringStringMap('list<text>')).toBe(false);
  });
});

describe('primitiveListElementType', () => {
  it('returns the element type of primitive lists', () => {
    expect(primitiveListElementType('list<text>')).toBe('text');
    expect(primitiveListElementType('frozen<list<int>>')).toBe('int');
  });

  it('returns null for non-lists and nested/unknown element types', () => {
    expect(primitiveListElementType('set<text>')).toBeNull();
    expect(primitiveListElementType('text')).toBeNull();
    expect(primitiveListElementType('list<list<int>>')).toBeNull();
    expect(primitiveListElementType('list<my_udt>')).toBeNull();
    expect(primitiveListElementType('list')).toBeNull();
  });
});

describe('isTextLikeOrTextList', () => {
  it('accepts text-like scalars and lists of them', () => {
    expect(isTextLikeOrTextList('text')).toBe(true);
    expect(isTextLikeOrTextList('list<varchar>')).toBe(true);
  });

  it('rejects other types', () => {
    expect(isTextLikeOrTextList('list<int>')).toBe(false);
    expect(isTextLikeOrTextList('int')).toBe(false);
  });
});

describe('supportsTtlWritetime', () => {
  const col = (cql_type: string, kind: 'partition_key' | 'clustering' | 'regular' | 'static' = 'regular') => ({
    cql_type,
    kind,
  });

  it('accepts single-cell regular and static columns', () => {
    for (const t of ['text', 'int', 'bigint', 'timestamp', 'uuid', 'blob', 'duration', 'decimal']) {
      expect(supportsTtlWritetime(col(t))).toBe(true);
    }
    expect(supportsTtlWritetime(col('text', 'static'))).toBe(true);
  });

  it('accepts frozen values, tuples and vectors', () => {
    expect(supportsTtlWritetime(col('frozen<list<int>>'))).toBe(true);
    expect(supportsTtlWritetime(col('frozen<address>'))).toBe(true);
    expect(supportsTtlWritetime(col('tuple<int, text>'))).toBe(true);
    expect(supportsTtlWritetime(col('vector<float, 3>'))).toBe(true);
  });

  it('rejects key columns', () => {
    expect(supportsTtlWritetime(col('text', 'partition_key'))).toBe(false);
    expect(supportsTtlWritetime(col('timestamp', 'clustering'))).toBe(false);
  });

  it('rejects counters, non-frozen collections and non-frozen UDTs', () => {
    expect(supportsTtlWritetime(col('counter'))).toBe(false);
    expect(supportsTtlWritetime(col('list<text>'))).toBe(false);
    expect(supportsTtlWritetime(col('set<int>'))).toBe(false);
    expect(supportsTtlWritetime(col('map<text, int>'))).toBe(false);
    expect(supportsTtlWritetime(col('address'))).toBe(false);
  });
});

describe('parseCqlType', () => {
  const prim = (name: string, frozen = false): CqlTypeNode => ({ kind: 'primitive', name, frozen });

  /** shop's types: address, Money (quoted), customer (with a nested address), and a pair of mutually recursive ones. */
  const types: UdtDefinition[] = [
    { keyspace: 'shop', name: 'address', fields: [{ name: 'street', type: 'text' }, { name: 'zip', type: 'int' }] },
    { keyspace: 'shop', name: 'Money', fields: [{ name: 'amount', type: 'decimal' }, { name: 'currency', type: 'text' }] },
    {
      keyspace: 'shop',
      name: 'customer',
      fields: [
        { name: 'home', type: 'frozen<address>' },
        { name: 'wallets', type: 'map<text, frozen<"Money">>' },
        { name: 'tags', type: 'set<text>' },
      ],
    },
    { keyspace: 'shop', name: 'ping', fields: [{ name: 'next', type: 'frozen<pong>' }] },
    { keyspace: 'shop', name: 'pong', fields: [{ name: 'next', type: 'frozen<ping>' }] },
  ];

  const address: CqlTypeNode = {
    kind: 'udt',
    name: 'address',
    keyspace: null,
    fields: [
      { name: 'street', type: prim('text') },
      { name: 'zip', type: prim('int') },
    ],
    frozen: false,
  };

  it('reads native types, case-insensitively', () => {
    expect(parseCqlType('text')).toEqual(prim('text'));
    expect(parseCqlType(' BigInt ')).toEqual(prim('bigint'));
    expect(parseCqlType('counter')).toEqual(prim('counter'));
  });

  it('reads collections, nested and frozen', () => {
    expect(parseCqlType('list<int>')).toEqual({ kind: 'list', element: prim('int'), frozen: false });
    expect(parseCqlType('set<frozen<list<text>>>')).toEqual({
      kind: 'set',
      element: { kind: 'list', element: prim('text'), frozen: true },
      frozen: false,
    });
    expect(parseCqlType('frozen<map<text, frozen<map<int, boolean>>>>')).toEqual({
      kind: 'map',
      key: prim('text'),
      value: { kind: 'map', key: prim('int'), value: prim('boolean'), frozen: true },
      frozen: true,
    });
  });

  it('reads tuples, which are always frozen, with or without frozen<>', () => {
    const tuple: CqlTypeNode = { kind: 'tuple', elements: [prim('int'), prim('text')], frozen: true };
    expect(parseCqlType('tuple<int, text>')).toEqual(tuple);
    expect(parseCqlType('frozen<tuple<int, text>>')).toEqual(tuple);
    expect(parseCqlType('tuple<int, tuple<text, list<int>>>')).toEqual({
      kind: 'tuple',
      elements: [prim('int'), { kind: 'tuple', elements: [prim('text'), { kind: 'list', element: prim('int'), frozen: false }], frozen: true }],
      frozen: true,
    });
  });

  it('resolves a UDT name to its fields, frozen or not', () => {
    expect(parseCqlType('address', types)).toEqual(address);
    expect(parseCqlType('frozen<address>', types)).toEqual({ ...address, frozen: true });
    // Unquoted names match case-insensitively, as in CQL.
    expect(parseCqlType('ADDRESS', types)).toMatchObject({ kind: 'udt', name: 'address' });
  });

  it('resolves UDTs nested in UDTs and in collections', () => {
    const customer = parseCqlType('frozen<customer>', types);
    expect(customer).toMatchObject({ kind: 'udt', name: 'customer', frozen: true });
    expect(customer.kind === 'udt' && customer.fields).toEqual([
      { name: 'home', type: { ...address, frozen: true } },
      {
        name: 'wallets',
        type: {
          kind: 'map',
          key: prim('text'),
          value: {
            kind: 'udt',
            name: 'Money',
            keyspace: null,
            fields: [
              { name: 'amount', type: prim('decimal') },
              { name: 'currency', type: prim('text') },
            ],
            frozen: true,
          },
          frozen: false,
        },
      },
      { name: 'tags', type: { kind: 'set', element: prim('text'), frozen: false } },
    ]);
    expect(parseCqlType('list<frozen<address>>', types)).toEqual({ kind: 'list', element: { ...address, frozen: true }, frozen: false });
    expect(parseCqlType('map<frozen<address>, frozen<tuple<int, frozen<address>>>>', types)).toEqual({
      kind: 'map',
      key: { ...address, frozen: true },
      value: { kind: 'tuple', elements: [prim('int'), { ...address, frozen: true }], frozen: true },
      frozen: false,
    });
  });

  it('matches a quoted name exactly, and a keyspace-qualified one in that keyspace only', () => {
    expect(parseCqlType('frozen<"Money">', types)).toMatchObject({ kind: 'udt', name: 'Money', frozen: true });
    expect(parseCqlType('"money"', types)).toMatchObject({ kind: 'unknown', reason: 'Unknown type "money"' });
    expect(parseCqlType('frozen<shop.address>', types)).toMatchObject({ kind: 'udt', name: 'address', keyspace: 'shop', frozen: true });
    expect(parseCqlType('frozen<other.address>', types)).toMatchObject({ kind: 'unknown', reason: 'Unknown type "other.address"' });
  });

  it('falls back to unknown (edited as JSON) for an unknown UDT name, keeping the rest of the tree', () => {
    expect(parseCqlType('frozen<address>')).toEqual({
      kind: 'unknown',
      type: 'address',
      reason: 'Unknown type "address"',
      frozen: true,
    });
    expect(parseCqlType('list<frozen<location>>', types)).toEqual({
      kind: 'list',
      element: { kind: 'unknown', type: 'location', reason: 'Unknown type "location"', frozen: true },
      frozen: false,
    });
  });

  it('falls back to unknown for types without an editor and for what does not parse', () => {
    expect(parseCqlType('vector<float, 3>')).toEqual({
      kind: 'unknown',
      type: 'vector<float, 3>',
      reason: 'No editor for vector types',
      frozen: false,
    });
    expect(parseCqlType('list<vector<float, 3>>')).toMatchObject({
      kind: 'list',
      element: { kind: 'unknown', type: 'vector<float, 3>' },
    });
    for (const bad of ['', 'list<int', 'map<text>', 'frozen<int, text>', 'list<int>>', "'org.example.MyType'", 'tuple<>']) {
      expect(parseCqlType(bad)).toMatchObject({ kind: 'unknown', reason: expect.stringMatching(/^Can't read the type/) });
    }
  });

  it('stops at a cycle of types instead of recursing forever', () => {
    let node = parseCqlType('frozen<ping>', types);
    let depth = 0;
    while (node.kind === 'udt') {
      node = node.fields[0]!.type;
      depth++;
    }
    expect(node).toMatchObject({ kind: 'unknown', reason: expect.stringMatching(/nested too deeply/) });
    expect(depth).toBeGreaterThan(10);
  });
});

describe('cqlTypeToString', () => {
  const types: UdtDefinition[] = [
    { keyspace: 'shop', name: 'address', fields: [{ name: 'street', type: 'text' }] },
    { keyspace: 'shop', name: 'Money', fields: [{ name: 'amount', type: 'decimal' }] },
  ];

  it('writes a parsed type back as CQL', () => {
    for (const type of [
      'text',
      'list<int>',
      'frozen<set<frozen<list<text>>>>',
      'map<text, frozen<"Money">>',
      'tuple<int, frozen<address>>',
      'frozen<shop.address>',
      'list<vector<float, 3>>',
    ]) {
      expect(cqlTypeToString(parseCqlType(type, types))).toBe(type);
    }
    // A tuple is written without its redundant frozen<>.
    expect(cqlTypeToString(parseCqlType('frozen<tuple<int, text>>'))).toBe('tuple<int, text>');
  });
});
