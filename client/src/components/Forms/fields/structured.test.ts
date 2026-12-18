import { describe, expect, it } from 'vitest';
import { parseCqlType, type UdtDefinition } from '@kassandra/shared';
import { draftFromText, draftToText, emptyDraft, hasStructuredEditor, isEmptyDraft, toDraft, toJson } from './structured.js';

const types: UdtDefinition[] = [
  {
    keyspace: 'shop',
    name: 'address',
    fields: [
      { name: 'street', type: 'text' },
      { name: 'zip', type: 'int' },
      { name: 'verified', type: 'boolean' },
      { name: 'geo', type: 'frozen<tuple<double, double>>' },
    ],
  },
  { keyspace: 'shop', name: 'customer', fields: [{ name: 'name', type: 'text' }, { name: 'home', type: 'frozen<address>' }] },
];
const type = (t: string) => parseCqlType(t, types);

describe('structured drafts', () => {
  it('round-trips a UDT, re-typing numbers and booleans and nesting tuples', () => {
    const node = type('address');
    const value = { street: 'Main', zip: 12345, verified: true, geo: [1.5, -2] };
    const draft = toDraft(node, value);
    expect(draft).toEqual({ fields: { street: 'Main', zip: '12345', verified: 'true', geo: ['1.5', '-2'] } });
    expect(toJson(node, draft)).toEqual(value);
  });

  it('turns empty fields into null, and fills in missing ones', () => {
    const node = type('address');
    expect(toJson(node, toDraft(node, { street: 'Main' }))).toEqual({
      street: 'Main',
      zip: null,
      verified: null,
      geo: [null, null],
    });
  });

  it('keeps a half-typed or too large number as text', () => {
    const node = type('tuple<int, bigint, double>');
    expect(toJson(node, ['12a', '9007199254740993', '1e3'])).toEqual(['12a', '9007199254740993', 1000]);
  });

  it('handles nested UDTs, lists of UDTs and maps of tuples', () => {
    const customer = type('frozen<customer>');
    const value = { name: 'Ada', home: { street: 'Main', zip: 1, verified: false, geo: [0, 0] } };
    expect(toJson(customer, toDraft(customer, value))).toEqual(value);

    const list = type('list<frozen<address>>');
    const items = [{ street: 'A', zip: 1, verified: null, geo: [null, null] }];
    expect(toJson(list, toDraft(list, items))).toEqual(items);

    const map = type('map<text, frozen<tuple<int, text>>>');
    expect(toDraft(map, { a: [1, 'x'] })).toEqual({ entries: [{ key: 'a', value: ['1', 'x'] }] });
    expect(toJson(map, toDraft(map, { a: [1, 'x'], b: [2, null] }))).toEqual({ a: [1, 'x'], b: [2, null] });
  });

  it('edits the parts it has no editor for as JSON text', () => {
    const node = parseCqlType('frozen<tuple<int, frozen<location>>>', types);
    const draft = toDraft(node, [1, { lat: 1 }]);
    expect(draft).toEqual(['1', '{"lat":1}']);
    expect(toJson(node, ['1', '{"lat": 2}'])).toEqual([1, { lat: 2 }]);
    expect(toJson(node, ['1', 'not json'])).toEqual([1, 'not json']);
  });

  it("emits '' for a column that started unset and is still empty, JSON otherwise", () => {
    const node = type('address');
    expect(draftToText(node, emptyDraft(node), true)).toBe('');
    expect(draftToText(node, emptyDraft(node), false)).toBe('{"street":null,"zip":null,"verified":null,"geo":[null,null]}');
    expect(isEmptyDraft(toDraft(type('list<frozen<address>>'), [{}]))).toBe(true);
    expect(draftFromText(node, '')).toEqual(emptyDraft(node));
    expect(draftFromText(node, 'not json')).toEqual(emptyDraft(node));
    expect(draftFromText(node, '{"street": "Main"}')).toMatchObject({ fields: { street: 'Main' } });
  });

  it('says which columns get a structured editor', () => {
    expect(hasStructuredEditor(type('address'))).toBe(true);
    expect(hasStructuredEditor(type('frozen<address>'))).toBe(true);
    expect(hasStructuredEditor(type('tuple<int, text>'))).toBe(true);
    expect(hasStructuredEditor(type('set<frozen<address>>'))).toBe(true);
    expect(hasStructuredEditor(type('map<text, frozen<address>>'))).toBe(true);
    expect(hasStructuredEditor(type('map<frozen<address>, int>'))).toBe(false);
    expect(hasStructuredEditor(type('list<int>'))).toBe(false);
    expect(hasStructuredEditor(type('frozen<location>'))).toBe(false);
  });
});
