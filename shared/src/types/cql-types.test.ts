import { describe, expect, it } from 'vitest';
import {
  getTypeInfo,
  isStringStringMap,
  isTextLikeOrTextList,
  mapKeyValueTypes,
  primitiveListElementType,
  rootCqlType,
  supportsTtlWritetime,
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
