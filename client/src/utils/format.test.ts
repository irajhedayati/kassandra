import { describe, expect, it } from 'vitest';
import { parseCqlType } from '@kassandra/shared';
import { containsStructured, formatStructuredValue, formatValueForDisplay, formatValueForEdit } from './format.js';

describe('formatValueForDisplay', () => {
  it('renders null/undefined as an empty string', () => {
    expect(formatValueForDisplay(null, 'text')).toBe('');
    expect(formatValueForDisplay(undefined, 'text')).toBe('');
  });

  it('pretty-prints maps', () => {
    expect(formatValueForDisplay({ a: '1' }, 'map<text, text>')).toBe(
      JSON.stringify({ a: '1' }, null, 2),
    );
  });

  it('compact-prints lists and sets', () => {
    expect(formatValueForDisplay(['a', 'b'], 'list<text>')).toBe('["a","b"]');
    expect(formatValueForDisplay(['a', 'b'], 'set<text>')).toBe('["a","b"]');
  });

  it('renders blobs as hex from a Uint8Array', () => {
    expect(formatValueForDisplay(new Uint8Array([0xde, 0xad]), 'blob')).toBe('dead');
  });

  it('renders blobs as hex from a Node Buffer JSON shape', () => {
    expect(formatValueForDisplay({ type: 'Buffer', data: [0xde, 0xad] }, 'blob')).toBe(
      'dead',
    );
  });

  it('renders timestamps as ISO strings', () => {
    const date = new Date('2024-01-01T00:00:00.000Z');
    expect(formatValueForDisplay(date, 'timestamp')).toBe(date.toISOString());
  });

  it('renders booleans as the literal string', () => {
    expect(formatValueForDisplay(true, 'boolean')).toBe('true');
    expect(formatValueForDisplay(false, 'boolean')).toBe('false');
  });
});

describe('formatValueForEdit', () => {
  it('keeps text values raw, unlike formatValueForDisplay', () => {
    expect(formatValueForEdit('hello "world"', 'text')).toBe('hello "world"');
  });

  it('falls back to formatValueForDisplay for non-text types', () => {
    expect(formatValueForEdit({ a: '1' }, 'map<text, text>')).toBe(
      formatValueForDisplay({ a: '1' }, 'map<text, text>'),
    );
  });

  it('renders null/undefined as an empty string', () => {
    expect(formatValueForEdit(null, 'text')).toBe('');
  });
});

describe('formatStructuredValue', () => {
  const types = [
    { keyspace: 'shop', name: 'address', fields: [{ name: 'street', type: 'text' }, { name: 'zip', type: 'int' }, { name: 'photo', type: 'blob' }] },
    { keyspace: 'shop', name: 'customer', fields: [{ name: 'name', type: 'text' }, { name: 'home', type: 'frozen<address>' }] },
  ];
  const show = (type: string, value: unknown) => formatStructuredValue(parseCqlType(type, types), value);

  it('shows a UDT as {field: value}, quoting text and escaping its quotes', () => {
    expect(show('address', { street: "O'Brien Rd", zip: 12345, photo: 'cafe' })).toBe(
      "{street: 'O''Brien Rd', zip: 12345, photo: 0xcafe}",
    );
    expect(show('frozen<address>', { street: 'Main' })).toBe("{street: 'Main', zip: null, photo: null}");
  });

  it('shows a tuple as (a, b), and nested values in their own format', () => {
    expect(show('tuple<int, text, boolean>', [1, 'a', false])).toBe("(1, 'a', false)");
    expect(show('frozen<customer>', { name: 'Ada', home: { street: 'Elm', zip: 2 } })).toBe(
      "{name: 'Ada', home: {street: 'Elm', zip: 2, photo: null}}",
    );
    expect(show('list<frozen<tuple<int, text>>>', [[1, 'a']])).toBe("[(1, 'a')]");
    expect(show('set<frozen<tuple<int, text>>>', [[1, 'a']])).toBe("{(1, 'a')}");
    expect(show('map<text, frozen<address>>', { home: { street: 'A', zip: 1 } })).toBe(
      "{'home': {street: 'A', zip: 1, photo: null}}",
    );
  });

  it('says which types it is for', () => {
    expect(containsStructured(parseCqlType('address', types))).toBe(true);
    expect(containsStructured(parseCqlType('tuple<int, int>'))).toBe(true);
    expect(containsStructured(parseCqlType('map<text, frozen<tuple<int, int>>>'))).toBe(true);
    expect(containsStructured(parseCqlType('list<int>'))).toBe(false);
    expect(containsStructured(parseCqlType('frozen<location>'))).toBe(false);
  });
});
