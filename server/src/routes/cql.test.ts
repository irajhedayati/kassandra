/**
 * POST /api/cql with a per-request consistency level, through the Express app.
 * Cassandra is a fake client that records the options of every statement.
 */
import http from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { types, type Client } from 'cassandra-driver';
import { DEFAULT_PROFILE } from '@kassandra/shared';
import { createApp } from '../app.js';
import { closeAllSessions, runWithSession, SESSION_HEADER, setActive } from '../cassandra/state.js';

const SESSION = 'cql-consistency-test';

describe('POST /api/cql consistency', () => {
  const app = createApp();
  let execute: ReturnType<typeof vi.fn>;
  let fail: Error | null;

  beforeEach(() => {
    fail = null;
    execute = vi.fn(async (query: string) => {
      if (fail && !query.startsWith('SELECT COUNT')) throw fail;
      if (query.startsWith('SELECT COUNT')) return { rows: [{ count: types.Long.fromNumber(2) }] };
      if (/\bIF\b/.test(query)) return { rows: [{ '[applied]': true }] };
      return { rows: [{ k: 1 }] };
    });
    const client = { execute, shutdown: vi.fn().mockResolvedValue(undefined) } as unknown as Client;
    runWithSession(SESSION, () =>
      setActive({
        client,
        profile: { ...DEFAULT_PROFILE, name: 'prod', consistency_level: 'LOCAL_QUORUM' },
        keyspace: 'ks',
      }),
    );
  });

  afterEach(() => closeAllSessions());

  // Sandboxes may forbid listening sockets, so feed the app a fake request and capture the response.
  const cql = (body: unknown) =>
    new Promise<{ status: number; json: any }>((resolve) => {
      const payload = JSON.stringify(body);
      const req = new http.IncomingMessage(new Socket());
      req.method = 'POST';
      req.url = '/api/cql';
      req.headers = {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload)),
        [SESSION_HEADER]: SESSION,
      };
      req.push(payload);
      req.push(null);
      const res = new http.ServerResponse(req);
      res.end = ((chunk?: unknown) => {
        resolve({ status: res.statusCode, json: chunk ? JSON.parse(String(chunk)) : undefined });
        return res;
      }) as typeof res.end;
      (app as unknown as http.RequestListener)(req, res);
    });

  /** The options passed with each statement, in order. */
  const optionsOf = () => execute.mock.calls.map((c) => c[2] as Record<string, unknown>);

  it("uses the profile's level without the fields, as before", async () => {
    const { status, json } = await cql({ query: 'SELECT * FROM ks.t' });

    expect(status).toBe(200);
    expect(json).toMatchObject({ success: true, consistency: 'LOCAL_QUORUM' });
    expect(json).not.toHaveProperty('serialConsistency');
    // Left to the connection's default execution profile.
    expect(optionsOf()[0]).not.toHaveProperty('consistency');
    expect(optionsOf()[0]).not.toHaveProperty('serialConsistency');
  });

  it('runs the statement at the requested level and reports it', async () => {
    const { json } = await cql({ query: 'SELECT * FROM ks.t', consistency: 'ONE' });

    expect(json).toMatchObject({ success: true, consistency: 'ONE' });
    expect(optionsOf()[0]).toMatchObject({ consistency: types.consistencies.one });
  });

  it('applies the level with parameters and paging too', async () => {
    const pagingState = Buffer.from('next').toString('base64');
    await cql({
      query: 'SELECT * FROM ks.t WHERE k = :k',
      params: { k: { type: 'int', value: '1' } },
      pagingState,
      consistency: 'QUORUM',
    });

    expect(optionsOf()[0]).toMatchObject({
      prepare: true,
      consistency: types.consistencies.quorum,
      pageState: Buffer.from('next'),
    });
  });

  it('counts the rows a DELETE matches at the same level', async () => {
    const { json } = await cql({ query: 'DELETE FROM ks.t WHERE k = 1', consistency: 'ALL' });

    expect(execute.mock.calls.map((c) => String(c[0]))).toEqual([
      'SELECT COUNT(*) FROM ks.t WHERE k = 1',
      'DELETE FROM ks.t WHERE k = 1',
    ]);
    expect(optionsOf().map((o) => o.consistency)).toEqual([types.consistencies.all, types.consistencies.all]);
    expect(json).toMatchObject({ success: true, consistency: 'ALL', affected: { count: 2, unit: 'row' } });
  });

  it('passes the serial consistency for a conditional statement and reports it', async () => {
    const { json } = await cql({
      query: 'INSERT INTO ks.t (k) VALUES (1) IF NOT EXISTS',
      consistency: 'LOCAL_QUORUM',
      serialConsistency: 'LOCAL_SERIAL',
    });

    expect(optionsOf()[0]).toMatchObject({
      consistency: types.consistencies.localQuorum,
      serialConsistency: types.consistencies.localSerial,
    });
    expect(json).toMatchObject({
      success: true,
      applied: true,
      consistency: 'LOCAL_QUORUM',
      serialConsistency: 'LOCAL_SERIAL',
    });
  });

  it("reports Cassandra's SERIAL default for a conditional statement without one", async () => {
    const { json } = await cql({ query: "UPDATE ks.t SET v = 'b' WHERE k = 1 IF v = 'a'" });

    expect(optionsOf()[0]).not.toHaveProperty('serialConsistency');
    expect(json).toMatchObject({ consistency: 'LOCAL_QUORUM', serialConsistency: 'SERIAL' });
  });

  it('ignores the serial consistency for a statement without IF', async () => {
    const { json } = await cql({
      query: 'CREATE TABLE IF NOT EXISTS ks.u (k int PRIMARY KEY)',
      serialConsistency: 'LOCAL_SERIAL',
    });

    expect(optionsOf()[0]).not.toHaveProperty('serialConsistency');
    expect(json).not.toHaveProperty('serialConsistency');
  });

  it('reports the level when the statement fails', async () => {
    fail = new Error('Cannot achieve consistency level ALL');
    const { status, json } = await cql({ query: 'SELECT * FROM ks.t', consistency: 'ALL' });

    expect(status).toBe(200);
    expect(json).toEqual({ success: false, message: 'Cannot achieve consistency level ALL', consistency: 'ALL' });
  });

  it('returns tuples as arrays and UDTs as objects', async () => {
    execute.mockResolvedValueOnce({
      rows: [{ pair: new types.Tuple(1, "it's"), home: { street: 'Main', geo: new types.Tuple(1.5, 2.5) } }],
    });
    const { json } = await cql({ query: 'SELECT pair, home FROM ks.t' });
    expect(json.rows).toEqual([{ pair: [1, "it's"], home: { street: 'Main', geo: [1.5, 2.5] } }]);
  });

  it('returns timestamp, blob and collection map keys as the values would be', async () => {
    execute.mockResolvedValueOnce({
      rows: [{ m: new Map<unknown, number>([[new Date('2026-12-20T08:30:00Z'), 1], [Buffer.from('cafe', 'hex'), 2], [[1, 2], 3]]) }],
    });
    const { json } = await cql({ query: 'SELECT m FROM ks.t' });
    expect(json.rows).toEqual([{ m: { '2026-12-20T08:30:00.000Z': 1, cafe: 2, '[1,2]': 3 } }]);
  });

  it('refuses an unknown consistency level with 400, running nothing', async () => {
    const { status, json } = await cql({ query: 'SELECT * FROM ks.t', consistency: 'quorum' });

    expect(status).toBe(400);
    expect(json).toEqual({
      success: false,
      message:
        'Unknown consistency level "quorum"; use one of ANY, ONE, TWO, THREE, QUORUM, ALL, LOCAL_QUORUM, EACH_QUORUM, SERIAL, LOCAL_SERIAL, LOCAL_ONE',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a serial consistency other than SERIAL or LOCAL_SERIAL with 400', async () => {
    const { status, json } = await cql({
      query: 'INSERT INTO ks.t (k) VALUES (1) IF NOT EXISTS',
      serialConsistency: 'QUORUM',
    });

    expect(status).toBe(400);
    expect(json).toEqual({
      success: false,
      message: 'Unknown serial consistency level "QUORUM"; use SERIAL or LOCAL_SERIAL',
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('answers 400 for any other invalid body as well', async () => {
    const { status, json } = await cql({ consistency: 'ONE' });

    expect(status).toBe(400);
    expect(json.success).toBe(false);
    expect(json.message).toMatch(/^query: /);
  });
});
