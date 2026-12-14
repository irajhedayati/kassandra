/**
 * The export routes through the Express app: `POST /api/data/:ks/:t/export`
 * and `POST /api/cql/export`. Cassandra is a fake client that serves a table
 * in pages and records every statement; the response is captured chunk by
 * chunk.
 */
import http from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'cassandra-driver';
import { DEFAULT_PROFILE, encodeRows, type ConnectionProfile, type Row } from '@kassandra/shared';
import { createApp } from '../app.js';
import { closeAllSessions, runWithSession, SESSION_HEADER, setActive } from '../cassandra/state.js';
import { EXPORT_FETCH_SIZE } from '../export/stream.js';

const SESSION = 'export-test';

/** system_schema.columns rows for `ks.t (k int, c int, v text, tags list<text>, PRIMARY KEY (k, c))`. */
const COLUMNS = [
  { column_name: 'k', type: 'int', kind: 'partition_key', position: 0, clustering_order: 'none' },
  { column_name: 'c', type: 'int', kind: 'clustering', position: 0, clustering_order: 'asc' },
  { column_name: 'v', type: 'text', kind: 'regular', position: -1, clustering_order: 'none' },
  { column_name: 'tags', type: 'list<text>', kind: 'regular', position: -1, clustering_order: 'none' },
];

/** 2,500 rows: three pages of 1,000. */
const TABLE = Array.from({ length: 2500 }, (_, i) => ({
  k: Math.floor(i / 10),
  c: i % 10,
  v: `value ${i}`,
  tags: i % 2 ? ['odd'] : [],
}));

const hex = (n: number) => Buffer.from(String(n)).toString('hex');

interface Captured {
  status: number;
  headers: http.OutgoingHttpHeaders;
  body: string;
  /** The response ended normally. */
  ended: boolean;
}

describe('export routes', () => {
  const app = createApp();
  let execute: ReturnType<typeof vi.fn>;
  /** Called with the request's response when the fake client is asked for page `n` (0-based). */
  let onPage: (n: number, res: http.ServerResponse) => void;
  let current: http.ServerResponse | null;

  /** Reads of the table (or the SELECT), without the schema lookups. */
  const reads = () =>
    execute.mock.calls.filter((c) => !String(c[0]).includes('system_schema.')) as [
      string,
      unknown[],
      Record<string, unknown>,
    ][];

  const connectAs = (profile: Partial<ConnectionProfile> = {}) => {
    execute = vi.fn(async (query: string, _params: unknown[], options: Record<string, unknown> = {}) => {
      if (query.includes('system_schema.columns')) return { rows: COLUMNS };
      if (query.includes('system_schema.')) return { rows: [] };
      const state = options['pageState'];
      const start = Buffer.isBuffer(state) ? Number(state.toString()) : 0;
      const size = Number(options['fetchSize'] ?? 5000);
      if (current) onPage(Math.floor(start / EXPORT_FETCH_SIZE), current);
      const end = Math.min(start + size, TABLE.length);
      const withMeta = query.includes('TTL(');
      return {
        rows: TABLE.slice(start, end).map((r) =>
          withMeta ? { ...r, kassandra_ttl_0: r.k === 0 ? 60 : null, kassandra_writetime_0: '1765000000000000' } : r,
        ),
        columns: [{ name: 'k' }, { name: 'c' }, { name: 'v' }, { name: 'tags' }],
        pageState: end < TABLE.length ? hex(end) : null,
      };
    });
    const client = { execute, shutdown: vi.fn().mockResolvedValue(undefined) } as unknown as Client;
    runWithSession(SESSION, () =>
      setActive({ client, profile: { ...DEFAULT_PROFILE, name: 'prod', ...profile }, keyspace: 'ks' }),
    );
  };

  beforeEach(() => {
    onPage = () => {};
    current = null;
    connectAs();
  });

  afterEach(() => closeAllSessions());

  // Sandboxes may forbid listening sockets, so feed the app a fake request and capture the response.
  const post = (url: string, body: unknown) =>
    new Promise<Captured>((resolve) => {
      const payload = JSON.stringify(body);
      const req = new http.IncomingMessage(new Socket());
      req.method = 'POST';
      req.url = url;
      req.headers = {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload)),
        [SESSION_HEADER]: SESSION,
      };
      req.push(payload);
      req.push(null);
      const res = new http.ServerResponse(req);
      current = res;
      const chunks: string[] = [];
      const done = (ended: boolean) =>
        resolve({ status: res.statusCode, headers: res.getHeaders(), body: chunks.join(''), ended });
      res.write = ((chunk: unknown) => {
        // The headers go out with the first write.
        (res as unknown as { _header: string })._header ??= 'sent';
        chunks.push(String(chunk));
        return true;
      }) as typeof res.write;
      res.end = ((chunk?: unknown) => {
        if (chunk) chunks.push(String(chunk));
        done(true);
        return res;
      }) as typeof res.end;
      res.destroy = (() => {
        done(false);
        return res;
      }) as typeof res.destroy;
      // A client that goes away: the export notices `close`, and nothing ends the response.
      res.once('close', () => setTimeout(() => done(false), 0));
      (app as unknown as http.RequestListener)(req, res);
    });

  const exportTable = (body: unknown) => post('/api/data/ks/t/export', body);
  const exportCql = (body: unknown) => post('/api/cql/export', body);
  const asRows = (rows: typeof TABLE) => rows as unknown as Row[];

  describe('POST /api/data/:keyspace/:table/export', () => {
    it('exports a table larger than one page completely, page by page', async () => {
      const res = await exportTable({ format: 'CSV' });

      expect(res.status).toBe(200);
      expect(res.ended).toBe(true);
      expect(res.body).toBe(encodeRows('CSV', ['k', 'c', 'tags', 'v'], asRows(TABLE)));
      expect(reads()).toHaveLength(3);
      expect(reads().map(([, , o]) => o['fetchSize'])).toEqual([1000, 1000, 1000]);
      expect(reads().map(([, , o]) => (o['pageState'] as Buffer | undefined)?.toString())).toEqual([
        undefined,
        '1000',
        '2000',
      ]);
    });

    it('names the file <keyspace>.<table>-<date>.<ext>', async () => {
      const res = await exportTable({ format: 'NDJSON', maxRows: 1 });
      expect(String(res.headers['content-disposition'])).toMatch(
        /^attachment; filename="?ks\.t-\d{4}-\d{2}-\d{2}\.ndjson"?$/,
      );
      expect(res.headers['content-type']).toBe('application/x-ndjson; charset=utf-8');
      expect(res.body).toBe('{"k":0,"c":0,"tags":[],"v":"value 0"}\n');
    });

    it('writes only the requested columns, in their order, with the filters applied', async () => {
      const res = await exportTable({
        format: 'JSON',
        columns: ['v', 'k'],
        filters: [{ column: 'k', operator: 'eq', value: '3' }],
        maxRows: 2,
      });

      expect(JSON.parse(res.body)).toEqual([
        { v: 'value 0', k: 0 },
        { v: 'value 1', k: 0 },
      ]);
      const [cql, params] = reads()[0]!;
      expect(cql).toBe('SELECT * FROM "ks"."t" WHERE "k" = ? ALLOW FILTERING');
      expect(params).toEqual([3]);
    });

    it('stops at maxRows', async () => {
      const res = await exportTable({ format: 'CSV', maxRows: 1500 });

      expect(res.body.split('\n')).toHaveLength(1 + 1500);
      expect(reads().map(([, , o]) => o['fetchSize'])).toEqual([1000, 500]);
    });

    it('adds the TTL and write time columns, as Copy does', async () => {
      const res = await exportTable({ format: 'CSV', columns: ['k', 'c', 'v'], withTtlWritetime: true, maxRows: 1 });

      expect(res.body).toBe(['k,c,v,v.ttl,v.writetime', '0,0,value 0,60,1765000000000000'].join('\n'));
      expect(reads()[0]![0]).toContain('TTL("v")');
    });

    it('stops paging when the client disconnects', async () => {
      onPage = (n, res) => {
        if (n === 1) res.emit('close');
      };

      const res = await exportTable({ format: 'CSV' });

      expect(res.ended).toBe(false);
      // The page being read when it left is the last one requested, and isn't written.
      expect(reads()).toHaveLength(2);
      expect(res.body).toBe(encodeRows('CSV', ['k', 'c', 'tags', 'v'], asRows(TABLE.slice(0, 1000))));
    });

    it('refuses an unknown column or format as JSON, before any read', async () => {
      const unknown = await exportTable({ format: 'CSV', columns: ['k', 'nope'] });
      expect(unknown.status).toBe(400);
      expect(JSON.parse(unknown.body)).toEqual({ success: false, message: 'Unknown column: nope' });

      const format = await exportTable({ format: 'XLSX' });
      expect(format.status).toBe(400);
      expect(JSON.parse(format.body)).toMatchObject({ success: false });
      expect(reads()).toHaveLength(0);
    });

    it('is allowed on a read-only profile', async () => {
      connectAs({ read_only: true });
      const res = await exportTable({ format: 'CSV', maxRows: 10 });
      expect(res.status).toBe(200);
      expect(res.body.split('\n')).toHaveLength(11);
    });
  });

  describe('POST /api/cql/export', () => {
    it('follows the paging of a SELECT to the end', async () => {
      const res = await exportCql({ query: 'SELECT * FROM ks.t;', format: 'JSON' });

      expect(res.status).toBe(200);
      expect(res.ended).toBe(true);
      expect(JSON.parse(res.body)).toEqual(TABLE);
      expect(reads()).toHaveLength(3);
      expect(reads()[0]![0]).toBe('SELECT * FROM ks.t');
      expect(String(res.headers['content-disposition'])).toMatch(/filename="?ks\.t-\d{4}-\d{2}-\d{2}\.json"?/);
    });

    it("names the file after a bare table with the connection's keyspace", async () => {
      const res = await exportCql({ query: 'SELECT * FROM t', format: 'TSV', maxRows: 1 });
      expect(String(res.headers['content-disposition'])).toMatch(/filename="?ks\.t-\d{4}-\d{2}-\d{2}\.tsv"?/);
    });

    it('binds parameters and uses the requested consistency', async () => {
      await exportCql({
        query: 'SELECT * FROM ks.t WHERE k = :k',
        params: { k: { type: 'int', value: '7' } },
        consistency: 'ONE',
        format: 'CSV',
        maxRows: 1,
      });

      const [cql, params, options] = reads()[0]!;
      expect(cql).toBe('SELECT * FROM ks.t WHERE k = ?');
      expect(params).toEqual([7]);
      expect(options).toMatchObject({ prepare: true, fetchSize: 1, consistency: 1 });
    });

    it('stops paging when the client disconnects', async () => {
      onPage = (n, res) => {
        if (n === 2) res.emit('close');
      };
      const res = await exportCql({ query: 'SELECT * FROM ks.t', format: 'NDJSON' });

      expect(res.ended).toBe(false);
      expect(reads()).toHaveLength(3);
      expect(res.body.split('\n').filter(Boolean)).toHaveLength(2000);
    });

    it('refuses anything but one SELECT, without running it', async () => {
      for (const query of [
        "INSERT INTO ks.t (k, c) VALUES (1, 1)",
        'SELECT * FROM ks.t; SELECT * FROM ks.u',
        'DELETE FROM ks.t WHERE k = 1',
        '',
      ]) {
        const res = await exportCql({ query, format: 'CSV' });
        expect(res.status, query).toBe(400);
        expect(JSON.parse(res.body)).toEqual({
          success: false,
          message: 'Only a single SELECT statement can be exported.',
        });
      }
      expect(execute).not.toHaveBeenCalled();
    });

    it('refuses a missing parameter', async () => {
      const res = await exportCql({ query: 'SELECT * FROM ks.t WHERE k = :k', format: 'CSV' });
      expect(res.status).toBe(400);
      expect(JSON.parse(res.body)).toEqual({ success: false, message: 'Missing value for parameter :k' });
    });

    it('is allowed on a read-only profile', async () => {
      connectAs({ read_only: true });
      const res = await exportCql({ query: 'SELECT * FROM ks.t', format: 'CSV', maxRows: 3 });
      expect(res.status).toBe(200);
      expect(res.body.split('\n')).toHaveLength(4);
    });
  });
});
