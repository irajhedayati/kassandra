import { describe, expect, it } from 'vitest';
import type { Row, RowMeta } from './types/query.js';
import {
  ROW_FORMATS,
  cellText,
  createRowCounter,
  createRowEncoder,
  encodeRows,
  metaColumnNames,
  withMetaColumns,
  type RowFormat,
} from './row-encoding.js';

const columns = ['k', 'name', 'tags', 'addr', 'data', 'ts', 'note'];
const rows: Row[] = [
  {
    k: 1,
    name: 'plain',
    tags: ['a', 'b'],
    addr: { street: 'Main', zip: 12345 },
    data: '0xcafe',
    ts: '2024-01-02T03:04:05.000Z',
    note: null,
  },
  { k: 2, name: 'with, comma and "quotes"', tags: [], addr: null, data: null, ts: null, note: true },
  { k: 3, name: 'multi\nline\ttab | pipe', tags: null, addr: { nested: { list: [1, 2] } }, data: '', ts: '' },
  { k: 4.5, name: '', tags: { x: 1 }, addr: {}, data: '0x', ts: '1970-01-01T00:00:00.000Z', note: false },
];

/** Encodes `rows` in batches of the given sizes (the last batch takes what is left). */
function chunked(format: RowFormat, cols: string[], all: Row[], sizes: number[]): string {
  const encoder = createRowEncoder(format, cols);
  let out = encoder.header();
  let i = 0;
  for (const size of sizes) {
    out += encoder.rows(all.slice(i, i + size));
    i += size;
  }
  out += encoder.rows(all.slice(i));
  return out + encoder.footer();
}

/** Every way to cut `n` rows into consecutive batches, with an empty batch thrown in. */
function splits(n: number): number[][] {
  if (n === 0) return [[], [0], [0, 0]];
  const out: number[][] = [];
  for (let mask = 0; mask < 1 << (n - 1); mask++) {
    const sizes: number[] = [];
    let size = 1;
    for (let i = 0; i < n - 1; i++) {
      if (mask & (1 << i)) {
        sizes.push(size);
        size = 1;
      } else size++;
    }
    sizes.push(size);
    out.push(sizes, [0, ...sizes]);
  }
  return out;
}

describe('cellText', () => {
  it('writes null as empty, scalars as they are, and collections and UDTs as JSON', () => {
    expect(cellText(null)).toBe('');
    expect(cellText(undefined)).toBe('');
    expect(cellText('x')).toBe('x');
    expect(cellText(0)).toBe('0');
    expect(cellText(false)).toBe('false');
    expect(cellText(['a', 1])).toBe('["a",1]');
    expect(cellText({ a: { b: [null] } })).toBe('{"a":{"b":[null]}}');
  });
});

describe('encodeRows', () => {
  it('writes CSV, quoting cells with commas, quotes or line breaks', () => {
    expect(encodeRows('CSV', columns, rows)).toBe(
      [
        'k,name,tags,addr,data,ts,note',
        '1,plain,"[""a"",""b""]","{""street"":""Main"",""zip"":12345}",0xcafe,2024-01-02T03:04:05.000Z,',
        '2,"with, comma and ""quotes""",[],,,,true',
        '3,"multi\nline\ttab | pipe",,"{""nested"":{""list"":[1,2]}}",,,',
        '4.5,,"{""x"":1}",{},0x,1970-01-01T00:00:00.000Z,false',
      ].join('\n'),
    );
  });

  it('writes TSV, turning tabs and line breaks into spaces', () => {
    expect(encodeRows('TSV', columns, rows)).toBe(
      [
        'k\tname\ttags\taddr\tdata\tts\tnote',
        '1\tplain\t["a","b"]\t{"street":"Main","zip":12345}\t0xcafe\t2024-01-02T03:04:05.000Z\t',
        '2\twith, comma and "quotes"\t[]\t\t\t\ttrue',
        '3\tmulti line tab | pipe\t\t{"nested":{"list":[1,2]}}\t\t\t',
        '4.5\t\t{"x":1}\t{}\t0x\t1970-01-01T00:00:00.000Z\tfalse',
      ].join('\n'),
    );
  });

  it('writes a Markdown table, escaping pipes and flattening line breaks', () => {
    expect(encodeRows('MD', ['a|b', 'c'], [{ 'a|b': 'x|y', c: 'one\r\ntwo' }, { c: null }])).toBe(
      ['| a\\|b | c |', '| --- | --- |', '| x\\|y | one two |', '|  |  |'].join('\n'),
    );
  });

  it('writes JSON as an indented array of objects in column order, missing values as null', () => {
    const out = encodeRows('JSON', columns, rows);
    const expected = rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? null])));
    expect(out).toBe(JSON.stringify(expected, null, 2));
    expect(Object.keys(JSON.parse(out)[2])).toEqual(columns);
    expect(JSON.parse(out)[2].note).toBeNull();
  });

  it('writes NDJSON as one compact object per line, each line ending with a newline', () => {
    const out = encodeRows('NDJSON', ['k', 'tags', 'missing'], rows.slice(0, 2));
    expect(out).toBe('{"k":1,"tags":["a","b"],"missing":null}\n{"k":2,"tags":[],"missing":null}\n');
  });

  it('writes only the header when there are no rows', () => {
    expect(encodeRows('CSV', ['a', 'b'], [])).toBe('a,b');
    expect(encodeRows('TSV', ['a', 'b'], [])).toBe('a\tb');
    expect(encodeRows('MD', ['a', 'b'], [])).toBe('| a | b |\n| --- | --- |');
    expect(encodeRows('JSON', ['a', 'b'], [])).toBe('[]');
    expect(encodeRows('NDJSON', ['a', 'b'], [])).toBe('');
  });

  it('keeps only the given columns', () => {
    expect(encodeRows('CSV', ['name', 'k'], rows.slice(0, 1))).toBe('name,k\nplain,1');
    expect(JSON.parse(encodeRows('JSON', ['k'], rows.slice(0, 2)))).toEqual([{ k: 1 }, { k: 2 }]);
  });
});

describe('createRowEncoder', () => {
  it.each(ROW_FORMATS)('%s: any batching gives the one-shot output', (format) => {
    for (const n of [0, 1, 2, rows.length]) {
      const subset = rows.slice(0, n);
      const expected = encodeRows(format, columns, subset);
      for (const sizes of splits(n)) {
        expect(chunked(format, columns, subset, sizes), `${n} rows in batches ${sizes.join('+')}`).toBe(
          expected,
        );
      }
    }
  });

  it('returns nothing for an empty batch', () => {
    for (const format of ROW_FORMATS) {
      const encoder = createRowEncoder(format, columns);
      encoder.header();
      expect(encoder.rows([])).toBe('');
    }
  });

  it('keeps separate state per encoder', () => {
    const a = createRowEncoder('JSON', ['k']);
    const b = createRowEncoder('JSON', ['k']);
    const outA = a.header() + a.rows([{ k: 1 }]) + a.rows([{ k: 2 }]) + a.footer();
    const outB = b.header() + b.rows([{ k: 3 }]) + b.footer();
    expect(JSON.parse(outA)).toEqual([{ k: 1 }, { k: 2 }]);
    expect(JSON.parse(outB)).toEqual([{ k: 3 }]);
  });
});

describe('withMetaColumns', () => {
  const micros = '1765116185123456';

  it('adds <column>.ttl and <column>.writetime after each column with metadata', () => {
    const rows: Row[] = [
      { k: 1, c: 1, v: 'a' },
      { k: 1, c: 2, v: null },
    ];
    const meta: RowMeta[] = [{ v: { ttl: 60, writetime: micros } }, { v: { ttl: null, writetime: null } }];

    const out = withMetaColumns(['k', 'c', 'v'], rows, new Set(['v']), (_row, i) => meta[i]);

    expect(out.columns).toEqual(['k', 'c', 'v', 'v.ttl', 'v.writetime']);
    expect(out.columns).toEqual(metaColumnNames(['k', 'c', 'v'], new Set(['v'])));
    expect(out.rows).toEqual([
      { k: 1, c: 1, v: 'a', 'v.ttl': 60, 'v.writetime': micros },
      { k: 1, c: 2, v: null, 'v.ttl': null, 'v.writetime': null },
    ]);
  });

  it('leaves the metadata columns empty for a row without metadata', () => {
    const out = withMetaColumns(['k', 'v'], [{ k: 1, v: 'a' }], new Set(['v']), () => undefined);
    expect(out.rows).toEqual([{ k: 1, v: 'a', 'v.ttl': null, 'v.writetime': null }]);
  });

  it('only adds them for the listed columns that have metadata', () => {
    expect(metaColumnNames(['k', 'v'], new Set(['v', 'hidden']))).toEqual(['k', 'v', 'v.ttl', 'v.writetime']);
  });
});

describe('createRowCounter', () => {
  // Rows whose text holds what the counter looks for: line breaks, quotes, braces, indentation.
  const tricky: Row[] = [
    ...rows,
    { k: 5, name: '{"a":\n  {', tags: [{ nested: ['  {'] }], addr: { x: { y: {} } }, note: '"' },
    { k: 6, name: '\n\n', tags: ['"\n"'], addr: null, data: '  {', ts: ',', note: '|' },
  ];

  it.each(ROW_FORMATS)('%s: counts every row after each batch the encoder writes', (format) => {
    for (const cols of [columns, ['name'], ['addr', 'tags']]) {
      const encoder = createRowEncoder(format, cols);
      const count = createRowCounter(format);
      expect(count(encoder.header())).toBe(0);
      let seen = 0;
      for (const batch of [tricky.slice(0, 1), [], tricky.slice(1, 4), tricky.slice(4)]) {
        seen += batch.length;
        expect(count(encoder.rows(batch)), `${cols.join(',')} after ${seen} rows`).toBe(seen);
      }
      expect(count(encoder.footer())).toBe(tricky.length);
    }
  });

  it.each(ROW_FORMATS)('%s: gives the same count whatever the chunks', (format) => {
    const text = encodeRows(format, columns, tricky);
    for (const size of [1, 2, 3, 7, 64]) {
      const count = createRowCounter(format);
      let total = 0;
      for (let i = 0; i < text.length; i += size) total = count(text.slice(i, i + size));
      expect(total, `chunks of ${size}`).toBe(tricky.length);
    }
  });

  it.each(ROW_FORMATS)('%s: counts no rows in an empty result', (format) => {
    expect(createRowCounter(format)(encodeRows(format, columns, []))).toBe(0);
  });
});
