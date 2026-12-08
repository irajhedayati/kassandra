/**
 * /api/history through the Express app: the history of the connected profile,
 * kept in a temporary file-backed configuration. Cassandra is a fake client;
 * these routes never query it.
 */
import fs from 'node:fs';
import http from 'node:http';
import { Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'cassandra-driver';
import { DEFAULT_PROFILE, type QueryHistoryRecordRequest } from '@kassandra/shared';
import { createApp } from '../app.js';
import { clearActive, closeAllSessions, runWithSession, SESSION_HEADER, setActive } from '../cassandra/state.js';
import { upsertProfile } from '../config/store.js';

const SESSION = 'history-test';

const run = (overrides: Partial<QueryHistoryRecordRequest> = {}): QueryHistoryRecordRequest => ({
  query: 'SELECT * FROM ks.t WHERE k = :k',
  params: [{ name: 'k', type: 'int', value: '1' }],
  started_at: '2026-12-07T10:00:00.000Z',
  duration_ms: 12,
  statements: 1,
  outcome: 'success',
  error: null,
  ...overrides,
});

describe('/api/history', () => {
  const app = createApp();
  let dir: string;

  // Sandboxes may forbid listening sockets, so feed the app a fake request and capture the response.
  const call = (method: string, url: string, body?: unknown) =>
    new Promise<{ status: number; json: any }>((resolve) => {
      const payload = body === undefined ? '' : JSON.stringify(body);
      const req = new http.IncomingMessage(new Socket());
      req.method = method;
      req.url = url;
      req.headers = {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload)),
        [SESSION_HEADER]: SESSION,
      };
      if (payload) req.push(payload);
      req.push(null);
      const res = new http.ServerResponse(req);
      res.end = ((chunk?: unknown) => {
        resolve({ status: res.statusCode, json: chunk ? JSON.parse(String(chunk)) : undefined });
        return res;
      }) as typeof res.end;
      (app as unknown as http.RequestListener)(req, res);
    });

  const connectAs = (name: string) => {
    const client = { execute: vi.fn(), shutdown: vi.fn().mockResolvedValue(undefined) } as unknown as Client;
    runWithSession(SESSION, () => setActive({ client, profile: { ...DEFAULT_PROFILE, name }, keyspace: null }));
  };

  const record = (body: unknown) => call('POST', '/api/history', body);
  const list = async (query = '') => (await call('GET', `/api/history${query}`)).json.data;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kassandra-history-'));
    process.env.KASSANDRA_HOME = dir;
    delete process.env.KASSANDRA_STORAGE;
    delete process.env.KASSANDRA_HISTORY_VALUES;
    await upsertProfile({ ...DEFAULT_PROFILE, name: 'dev' });
    await upsertProfile({ ...DEFAULT_PROFILE, name: 'prod' });
    connectAs('dev');
  });
  afterEach(async () => {
    await closeAllSessions();
    delete process.env.KASSANDRA_HOME;
    delete process.env.KASSANDRA_HISTORY_VALUES;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('POST /', () => {
    it('records a run for the connected profile and returns it', async () => {
      const { status, json } = await record(run());
      expect(status).toBe(200);
      expect(json.data).toEqual({ id: expect.any(String), profile: 'dev', ...run() });
      expect(await list()).toEqual({ entries: [json.data], next_cursor: null });
    });

    it('records a failed run with the error of the failing statement', async () => {
      const failed = run({
        query: "INSERT INTO ks.t (k) VALUES (1); INSERT INTO ks.missing (k) VALUES (2); SELECT * FROM ks.t",
        params: [],
        statements: 2,
        outcome: 'partial',
        error: 'unconfigured table missing',
      });
      expect((await record(failed)).status).toBe(200);
      expect((await list()).entries).toEqual([{ id: expect.any(String), profile: 'dev', ...failed }]);
    });

    it('keeps one entry when the same text and parameters run again, with the new time', async () => {
      await record(run({ outcome: 'failed', error: 'boom' }));
      const again = (await record(run({ started_at: '2026-12-07T11:00:00.000Z', duration_ms: 3 }))).json.data;
      expect((await list()).entries).toEqual([again]);
      expect(again).toMatchObject({ started_at: '2026-12-07T11:00:00.000Z', outcome: 'success', error: null });
    });

    it('moves a re-run to the top, above newer different runs', async () => {
      await record(run());
      await record(run({ query: 'SELECT now() FROM system.local', params: [], started_at: '2026-12-07T10:30:00.000Z' }));
      await record(run({ started_at: '2026-12-07T11:00:00.000Z' }));
      expect((await list()).entries.map((e: { query: string }) => e.query)).toEqual([
        'SELECT * FROM ks.t WHERE k = :k',
        'SELECT now() FROM system.local',
      ]);
    });

    it('keeps separate entries for different parameter values or different text', async () => {
      await record(run());
      await record(run({ params: [{ name: 'k', type: 'int', value: '2' }] }));
      await record(run({ params: [{ name: 'k', type: 'bigint', value: '2' }] }));
      await record(run({ query: 'select * from ks.t where k = :k' }));
      expect((await list()).entries).toHaveLength(4);
    });

    it('stores parameter types without values when KASSANDRA_HISTORY_VALUES=false', async () => {
      process.env.KASSANDRA_HISTORY_VALUES = 'false';
      const { json } = await record(run());
      expect(json.data.params).toEqual([{ name: 'k', type: 'int', value: '' }]);
      // Runs that differ only in their values are then the same run.
      await record(run({ params: [{ name: 'k', type: 'int', value: '2' }], started_at: '2026-12-07T11:00:00.000Z' }));
      expect((await list()).entries).toEqual([expect.objectContaining({ started_at: '2026-12-07T11:00:00.000Z' })]);
    });

    it('keeps the history of each profile apart', async () => {
      await record(run());
      connectAs('prod');
      expect((await list()).entries).toEqual([]);
      await record(run());
      expect((await list()).entries).toEqual([expect.objectContaining({ profile: 'prod' })]);
    });

    it('rejects an invalid body without touching the history', async () => {
      await record(run());
      for (const body of [
        { ...run(), query: '  ' },
        { ...run(), outcome: 'maybe' },
        { ...run(), statements: 0 },
        { ...run(), duration_ms: -1 },
        { ...run(), params: [{ name: 'k', type: 'int' }] },
        { ...run(), started_at: 'yesterday' },
      ]) {
        const { status, json } = await record(body);
        expect(status, JSON.stringify(body)).toBe(400);
        expect(json.ok).toBe(false);
      }
      expect((await list()).entries).toHaveLength(1);
    });

    it('answers 404 when the connected profile has been deleted', async () => {
      connectAs('gone');
      const { status, json } = await record(run());
      expect(status).toBe(404);
      expect(json.message).toContain('Unknown connection "gone"');
    });
  });

  describe('GET /', () => {
    it('lists newest first, searches the text and pages with the cursor', async () => {
      for (let i = 0; i < 5; i++) {
        await record(run({ query: `SELECT ${i} FROM ks.t`, params: [], started_at: `2026-12-07T10:0${i}:00.000Z` }));
      }
      await record(run({ query: 'INSERT INTO ks.t (k) VALUES (1)', params: [], started_at: '2026-12-07T10:09:00.000Z' }));

      const first = await list('?search=select&limit=3');
      expect(first.entries.map((e: { query: string }) => e.query)).toEqual([
        'SELECT 4 FROM ks.t',
        'SELECT 3 FROM ks.t',
        'SELECT 2 FROM ks.t',
      ]);
      const second = await list(`?search=select&limit=3&cursor=${encodeURIComponent(first.next_cursor)}`);
      expect(second.entries.map((e: { query: string }) => e.query)).toEqual(['SELECT 1 FROM ks.t', 'SELECT 0 FROM ks.t']);
      expect(second.next_cursor).toBeNull();

      expect((await list('?search=')).entries).toHaveLength(6);
    });

    it('rejects a cursor it did not hand out and a bad limit', async () => {
      expect((await call('GET', '/api/history?cursor=nope')).status).toBe(400);
      expect((await call('GET', '/api/history?limit=zero')).status).toBe(400);
    });
  });

  describe('DELETE', () => {
    it('deletes one entry, and 404 for an unknown id', async () => {
      const a = (await record(run())).json.data;
      const b = (await record(run({ query: 'SELECT 1 FROM ks.t', params: [] }))).json.data;
      expect(await call('DELETE', `/api/history/${a.id}`)).toEqual({ status: 200, json: { ok: true, data: null } });
      expect((await list()).entries).toEqual([b]);
      expect((await call('DELETE', `/api/history/${a.id}`)).status).toBe(404);
    });

    it('clears the history of the connected profile only', async () => {
      await record(run());
      connectAs('prod');
      await record(run());
      expect(await call('DELETE', '/api/history')).toEqual({ status: 200, json: { ok: true, data: null } });
      expect((await list()).entries).toEqual([]);
      connectAs('dev');
      expect((await list()).entries).toHaveLength(1);
    });
  });

  describe('when not connected', () => {
    beforeEach(() => runWithSession(SESSION, () => clearActive()));

    it.each([
      ['GET', '/api/history', undefined],
      ['POST', '/api/history', run()],
      ['DELETE', '/api/history/some-id', undefined],
      ['DELETE', '/api/history', undefined],
    ])('%s %s answers 409', async (method, url, body) => {
      const { status, json } = await call(method, url, body);
      expect(status).toBe(409);
      expect(json).toEqual({ ok: false, message: 'Not connected. Connect to a Cassandra cluster first.' });
    });
  });
});
