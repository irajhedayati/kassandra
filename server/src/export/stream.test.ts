/**
 * `streamExport` against a fake response: paging, `maxRows`, the client going
 * away, back-pressure and failures before and after the first byte.
 */
import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { encodeRows, type Row } from '@kassandra/shared';
import {
  EXPORT_FETCH_SIZE,
  exportFileName,
  selectBaseName,
  streamExport,
  type ExportPage,
} from './stream.js';

/** Enough of an Express response for `streamExport`. */
class FakeResponse extends EventEmitter {
  chunks: string[] = [];
  headers: Record<string, string> = {};
  statusCode = 0;
  headersSent = false;
  writableFinished = false;
  ended = false;
  destroyed: Error | null = null;
  jsonBody: unknown;
  /** What `write` returns; false makes the export wait for `drain`. */
  writeResult = true;
  onWrite: (chunk: string) => void = () => {};

  status(code: number) {
    this.statusCode = code;
    return this;
  }
  attachment(name: string) {
    this.headers['content-disposition'] = `attachment; filename="${name}"`;
    return this;
  }
  setHeader(name: string, value: string) {
    this.headers[name.toLowerCase()] = value;
  }
  write(chunk: string) {
    this.headersSent = true;
    this.chunks.push(chunk);
    this.onWrite(chunk);
    return this.writeResult;
  }
  end() {
    this.ended = true;
    this.writableFinished = true;
  }
  json(body: unknown) {
    this.jsonBody = body;
    this.headersSent = true;
  }
  destroy(err: Error) {
    this.destroyed = err;
  }
  /** The client disconnects. */
  disconnect() {
    this.emit('close');
  }
  get body() {
    return this.chunks.join('');
  }
}

const asResponse = (res: FakeResponse) => res as unknown as Response;

const columns = ['k', 'v'];
const allRows: Row[] = Array.from({ length: 7 }, (_, i) => ({ k: i, v: `row ${i}` }));

/** Serves `allRows` in pages of `pageSize` (ignoring the requested size), recording each request. */
function pager(pageSize = 3) {
  const fetchPage = vi.fn(async (pagingState: string | null, fetchSize: number): Promise<ExportPage> => {
    void fetchSize;
    const start = pagingState === null ? 0 : Number(pagingState);
    const end = start + pageSize;
    return { columns, rows: allRows.slice(start, end), pagingState: end < allRows.length ? String(end) : null };
  });
  return fetchPage;
}

describe('streamExport', () => {
  it('writes every page, then ends', async () => {
    const res = new FakeResponse();
    const fetchPage = pager();

    const outcome = await streamExport(asResponse(res), { format: 'CSV', baseName: 'ks.t', fetchPage });

    expect(outcome).toEqual({ rows: 7, aborted: false });
    expect(fetchPage.mock.calls).toEqual([
      [null, EXPORT_FETCH_SIZE],
      ['3', EXPORT_FETCH_SIZE],
      ['6', EXPORT_FETCH_SIZE],
    ]);
    expect(res.body).toBe(encodeRows('CSV', columns, allRows));
    // The header, then one chunk per page.
    expect(res.chunks).toHaveLength(4);
    expect(res.ended).toBe(true);
    expect(res.statusCode).toBe(200);
  });

  it('gives the same text as a one-shot encoding in every format', async () => {
    for (const format of ['CSV', 'TSV', 'JSON', 'NDJSON', 'MD'] as const) {
      const res = new FakeResponse();
      await streamExport(asResponse(res), { format, baseName: 'ks.t', fetchPage: pager(2) });
      expect(res.body, format).toBe(encodeRows(format, columns, allRows));
    }
  });

  it('names the file and sets its type', async () => {
    const res = new FakeResponse();
    await streamExport(asResponse(res), {
      format: 'NDJSON',
      baseName: 'ks.t',
      fetchPage: pager(),
      now: new Date(2026, 0, 5, 23, 59),
    });
    expect(res.headers['content-disposition']).toBe('attachment; filename="ks.t-2026-01-05.ndjson"');
    expect(res.headers['content-type']).toBe('application/x-ndjson; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('stops at maxRows, asking only for the rows it still needs', async () => {
    const res = new FakeResponse();
    const fetchPage = pager();

    const outcome = await streamExport(asResponse(res), {
      format: 'JSON',
      baseName: 'ks.t',
      maxRows: 4,
      fetchPage,
    });

    expect(outcome).toEqual({ rows: 4, aborted: false });
    expect(fetchPage.mock.calls).toEqual([
      [null, 4],
      ['3', 1],
    ]);
    expect(JSON.parse(res.body)).toEqual(allRows.slice(0, 4));
  });

  it('does not read past a page that reaches maxRows', async () => {
    const fetchPage = pager();
    await streamExport(asResponse(new FakeResponse()), { format: 'CSV', baseName: 't', maxRows: 3, fetchPage });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('writes the header of an empty result', async () => {
    const res = new FakeResponse();
    const fetchPage = vi.fn(async () => ({ columns, rows: [], pagingState: null }));
    const outcome = await streamExport(asResponse(res), { format: 'JSON', baseName: 't', fetchPage });
    expect(outcome).toEqual({ rows: 0, aborted: false });
    expect(res.body).toBe('[]');
    expect(res.ended).toBe(true);
  });

  it('stops paging when the client disconnects', async () => {
    const res = new FakeResponse();
    const fetchPage = pager();
    // Gone as soon as the first rows are written.
    res.onWrite = (chunk) => {
      if (chunk.includes('row 0')) res.disconnect();
    };

    const outcome = await streamExport(asResponse(res), { format: 'CSV', baseName: 't', fetchPage });

    expect(outcome).toEqual({ rows: 3, aborted: true });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(res.ended).toBe(false);
  });

  it('drops a page that arrives after the client disconnected', async () => {
    const res = new FakeResponse();
    const inner = pager();
    const fetchPage = vi.fn(async (state: string | null, size: number) => {
      const page = await inner(state, size);
      if (state === '3') res.disconnect();
      return page;
    });

    const outcome = await streamExport(asResponse(res), { format: 'CSV', baseName: 't', fetchPage });

    expect(outcome).toEqual({ rows: 3, aborted: true });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(res.body).not.toContain('row 3');
  });

  it('sends nothing when the client is gone before the first page', async () => {
    const res = new FakeResponse();
    const fetchPage = vi.fn(async () => {
      res.disconnect();
      return { columns, rows: allRows, pagingState: null };
    });
    const outcome = await streamExport(asResponse(res), { format: 'CSV', baseName: 't', fetchPage });
    expect(outcome).toEqual({ rows: 0, aborted: true });
    expect(res.chunks).toEqual([]);
  });

  it('waits for drain when the response is full', async () => {
    const res = new FakeResponse();
    res.writeResult = false;
    const fetchPage = pager();
    const done = streamExport(asResponse(res), { format: 'CSV', baseName: 't', fetchPage });

    await vi.waitFor(() => expect(res.chunks).toHaveLength(1));
    // Still waiting: the first page isn't written yet.
    await new Promise((r) => setTimeout(r, 5));
    expect(res.chunks).toHaveLength(1);

    res.writeResult = true;
    res.emit('drain');
    expect(await done).toEqual({ rows: 7, aborted: false });
    expect(res.body).toBe(encodeRows('CSV', columns, allRows));
  });

  it('lets a failure on the first page reach the caller, with nothing sent', async () => {
    const res = new FakeResponse();
    const fetchPage = vi.fn(async () => {
      throw Object.assign(new Error('Unknown filter column: x'), { status: 400 });
    });
    await expect(streamExport(asResponse(res), { format: 'CSV', baseName: 't', fetchPage })).rejects.toThrow(
      'Unknown filter column: x',
    );
    expect(res.headersSent).toBe(false);
  });

  it('destroys the response when a later page fails, so the file is not silently cut short', async () => {
    const res = new FakeResponse();
    const inner = pager();
    const error = new Error('Cassandra timeout');
    const fetchPage = vi.fn(async (state: string | null, size: number) => {
      if (state === '3') throw error;
      return inner(state, size);
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const outcome = await streamExport(asResponse(res), { format: 'CSV', baseName: 't', fetchPage });

    expect(outcome).toEqual({ rows: 3, aborted: true });
    expect(res.destroyed).toBe(error);
    expect(res.ended).toBe(false);
  });
});

describe('exportFileName', () => {
  it('is <name>-<yyyy-mm-dd>.<ext> in local time', () => {
    const now = new Date(2026, 11, 14, 0, 30);
    expect(exportFileName('ks.t', 'CSV', now)).toBe('ks.t-2026-12-14.csv');
    expect(exportFileName('ks.t', 'TSV', now)).toBe('ks.t-2026-12-14.tsv');
    expect(exportFileName('ks.t', 'JSON', now)).toBe('ks.t-2026-12-14.json');
  });

  it('replaces characters a file name cannot hold', () => {
    expect(exportFileName('ks.a/b:"c"', 'CSV', new Date(2026, 0, 1))).toBe('ks.a_b__c_-2026-01-01.csv');
  });
});

describe('selectBaseName', () => {
  it('is the keyspace and table the SELECT reads', () => {
    expect(selectBaseName('SELECT * FROM ks.t WHERE k = ?')).toBe('ks.t');
    expect(selectBaseName('select a, b from Ks . Users limit 5')).toBe('ks.users');
    expect(selectBaseName('SELECT * FROM "MyKs"."My ""T"""')).toBe('MyKs.My "T"');
  });

  it("uses the connection's keyspace for a bare table, and `query` without one", () => {
    expect(selectBaseName('SELECT * FROM t', 'ks')).toBe('ks.t');
    expect(selectBaseName('SELECT * FROM t')).toBe('t');
    expect(selectBaseName('SELECT now() FROM')).toBe('query');
    expect(selectBaseName('SELECT 1')).toBe('query');
  });

  it('ignores FROM in comments, strings and quoted names', () => {
    expect(selectBaseName("SELECT \"from x\", 'from y' /* from z */ FROM ks.t")).toBe('ks.t');
  });
});
