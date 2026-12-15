/**
 * Tracing through the Express app: `trace: true` on POST /api/cql and
 * GET /api/cql/traces/:id. Cassandra is a fake client whose
 * `metadata.getTrace()` and `system_traces.sessions` lookup are scripted.
 */
import http from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { types, type Client } from 'cassandra-driver';
import { DEFAULT_PROFILE } from '@kassandra/shared';
import { createApp } from '../app.js';
import { closeAllSessions, runWithSession, SESSION_HEADER, setActive } from '../cassandra/state.js';

const SESSION = 'cql-trace-test';
const TRACE_ID = '1d0b5d70-bb2c-11f0-9a5c-3f1e2a6b7c8d';

/** What the driver's `metadata.getTrace()` resolves to for a finished trace. */
const driverTrace = () => ({
  requestType: 'Execute CQL3 query',
  coordinator: types.InetAddress.fromString('10.0.0.1'),
  parameters: new Map([
    ['query', 'SELECT * FROM ks.t'],
    ['consistency_level', 'LOCAL_QUORUM'],
  ]),
  startedAt: new Date('2026-12-15T10:00:00.000Z'),
  duration: 1834,
  clientAddress: types.InetAddress.fromString('10.0.0.9'),
  events: [
    {
      id: types.TimeUuid.fromString('1d0b5d71-bb2c-11f0-9a5c-3f1e2a6b7c8d'),
      activity: 'Parsing SELECT * FROM ks.t',
      source: types.InetAddress.fromString('10.0.0.1'),
      elapsed: 120,
      thread: 'Native-Transport-Requests-1',
    },
    {
      id: types.TimeUuid.fromString('1d0b5d72-bb2c-11f0-9a5c-3f1e2a6b7c8d'),
      activity: 'Read 1 live rows and 0 tombstone cells',
      source: types.InetAddress.fromString('10.0.0.2'),
      elapsed: 640,
      thread: 'ReadStage-2',
    },
  ],
});

const notRetrieved = () => new Error(`Trace ${TRACE_ID} could not fully retrieved after 5 attempts`);

describe('CQL tracing', () => {
  const app = createApp();
  let execute: ReturnType<typeof vi.fn>;
  let getTrace: ReturnType<typeof vi.fn>;
  /** The `system_traces.sessions` row the fake cluster holds: none, unfinished or finished. */
  let session: { duration: number | null } | null;

  beforeEach(() => {
    session = null;
    getTrace = vi.fn();
    execute = vi.fn(async (query: string) => {
      if (query.includes('system_traces.sessions')) return { rows: session ? [session] : [] };
      return { rows: [{ k: 1 }], info: { traceId: types.Uuid.fromString(TRACE_ID) } };
    });
    const client = {
      execute,
      metadata: { getTrace },
      shutdown: vi.fn().mockResolvedValue(undefined),
    } as unknown as Client;
    runWithSession(SESSION, () =>
      setActive({ client, profile: { ...DEFAULT_PROFILE, name: 'prod' }, keyspace: 'ks' }),
    );
  });

  afterEach(() => closeAllSessions());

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

  const optionsOf = () => execute.mock.calls.map((c) => c[2] as Record<string, unknown>);

  describe('POST /api/cql', () => {
    it('runs the statement with tracing on and returns the trace ID', async () => {
      const { status, json } = await call('POST', '/api/cql', { query: 'SELECT * FROM ks.t', trace: true });

      expect(status).toBe(200);
      expect(optionsOf()[0]).toMatchObject({ traceQuery: true });
      expect(json).toMatchObject({ success: true, rows: [{ k: 1 }], traceId: TRACE_ID });
    });

    it('changes nothing without trace', async () => {
      const { json } = await call('POST', '/api/cql', { query: 'SELECT * FROM ks.t' });

      expect(optionsOf()[0]).not.toHaveProperty('traceQuery');
      expect(json).toMatchObject({ success: true, rows: [{ k: 1 }] });
      expect(json).not.toHaveProperty('traceId');
    });

    it('traces the DELETE but not the row count run before it', async () => {
      execute.mockImplementation(async (query: string) =>
        query.startsWith('SELECT COUNT')
          ? { rows: [{ count: types.Long.fromNumber(1) }] }
          : { rows: [], info: { traceId: types.Uuid.fromString(TRACE_ID) } },
      );

      const { json } = await call('POST', '/api/cql', { query: 'DELETE FROM ks.t WHERE k = 1', trace: true });

      expect(optionsOf()[0]).not.toHaveProperty('traceQuery');
      expect(optionsOf()[1]).toMatchObject({ traceQuery: true });
      expect(json).toMatchObject({ success: true, traceId: TRACE_ID, affected: { count: 1, unit: 'row' } });
    });

    it('refuses a trace flag that is not a boolean', async () => {
      const { status, json } = await call('POST', '/api/cql', { query: 'SELECT * FROM ks.t', trace: 'yes' });

      expect(status).toBe(400);
      expect(json).toMatchObject({ success: false, message: expect.stringContaining('trace') });
      expect(execute).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/cql/traces/:id', () => {
    it('returns a complete trace: coordinator, request, parameters, duration and every event', async () => {
      getTrace.mockResolvedValue(driverTrace());

      const { status, json } = await call('GET', `/api/cql/traces/${TRACE_ID}`);

      expect(status).toBe(200);
      expect(String(getTrace.mock.calls[0]![0])).toBe(TRACE_ID);
      expect(json).toEqual({
        ok: true,
        data: {
          ready: true,
          trace: {
            id: TRACE_ID,
            coordinator: '10.0.0.1',
            requestType: 'Execute CQL3 query',
            parameters: { query: 'SELECT * FROM ks.t', consistency_level: 'LOCAL_QUORUM' },
            startedAt: '2026-12-15T10:00:00.000Z',
            durationMicros: 1834,
            clientAddress: '10.0.0.9',
            events: [
              {
                id: '1d0b5d71-bb2c-11f0-9a5c-3f1e2a6b7c8d',
                source: '10.0.0.1',
                thread: 'Native-Transport-Requests-1',
                elapsedMicros: 120,
                activity: 'Parsing SELECT * FROM ks.t',
              },
              {
                id: '1d0b5d72-bb2c-11f0-9a5c-3f1e2a6b7c8d',
                source: '10.0.0.2',
                thread: 'ReadStage-2',
                elapsedMicros: 640,
                activity: 'Read 1 live rows and 0 tombstone cells',
              },
            ],
          },
        },
      });
      // Found on the first try: no need to look at the session row.
      expect(execute).not.toHaveBeenCalled();
    });

    it('accepts the ID in upper case', async () => {
      getTrace.mockResolvedValue(driverTrace());

      const { json } = await call('GET', `/api/cql/traces/${TRACE_ID.toUpperCase()}`);

      expect(json.data.trace.id).toBe(TRACE_ID);
    });

    it('asks again while the session has no duration, then says the trace is not ready yet', async () => {
      session = { duration: null };
      getTrace.mockRejectedValue(notRetrieved());

      const { status, json } = await call('GET', `/api/cql/traces/${TRACE_ID}`);

      expect(status).toBe(200);
      expect(getTrace).toHaveBeenCalledTimes(2);
      expect(json).toEqual({
        ok: true,
        data: { ready: false, message: expect.stringMatching(/^Trace not ready yet/) },
      });
      expect(String(execute.mock.calls[0]![0])).toBe(
        'SELECT duration FROM system_traces.sessions WHERE session_id = ?',
      );
      expect(String(execute.mock.calls[0]![1][0])).toBe(TRACE_ID);
    });

    it('returns the trace when it completes on the second try', async () => {
      session = { duration: null };
      getTrace.mockRejectedValueOnce(notRetrieved()).mockResolvedValueOnce(driverTrace());

      const { json } = await call('GET', `/api/cql/traces/${TRACE_ID}`);

      expect(getTrace).toHaveBeenCalledTimes(2);
      expect(json.data).toMatchObject({ ready: true, trace: { id: TRACE_ID, durationMicros: 1834 } });
    });

    it('answers 404 for an unknown trace ID', async () => {
      getTrace.mockRejectedValue(notRetrieved());

      const { status, json } = await call('GET', `/api/cql/traces/${TRACE_ID}`);

      expect(status).toBe(404);
      expect(json).toEqual({ ok: false, message: expect.stringContaining(`No trace ${TRACE_ID}`) });
      // No session row: no point asking the driver again.
      expect(getTrace).toHaveBeenCalledTimes(1);
    });

    it('passes on any other failure of a finished trace', async () => {
      session = { duration: 1834 };
      getTrace.mockRejectedValue(new Error('Unauthorized to read system_traces.events'));

      const { status, json } = await call('GET', `/api/cql/traces/${TRACE_ID}`);

      expect(status).toBe(500);
      expect(json).toEqual({ ok: false, message: 'Unauthorized to read system_traces.events' });
    });

    it('answers 400 for an ID that is not a UUID, querying nothing', async () => {
      const { status, json } = await call('GET', '/api/cql/traces/not-a-uuid');

      expect(status).toBe(400);
      expect(json).toEqual({ ok: false, message: expect.stringContaining('Invalid trace ID') });
      expect(getTrace).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    });

    it('answers 409 when not connected', async () => {
      closeAllSessions();

      const { status } = await call('GET', `/api/cql/traces/${TRACE_ID}`);

      expect(status).toBe(409);
    });
  });
});
