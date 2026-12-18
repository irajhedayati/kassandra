/**
 * CREATE INDEX / DROP INDEX and the cluster capabilities, through the Express
 * app. Cassandra is a fake client that answers system_schema lookups and
 * system.local from fixtures and records the other statements.
 */
import http from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'cassandra-driver';
import { DEFAULT_PROFILE, type ConnectionProfile } from '@kassandra/shared';
import { createApp } from '../app.js';
import { closeAllSessions, runWithSession, SESSION_HEADER, setActive } from '../cassandra/state.js';

const SESSION = 'indexes-test';

const SCHEMA: Record<string, Record<string, unknown>[]> = {
  columns: [
    { keyspace_name: 'shop', table_name: 'orders', column_name: 'id', type: 'uuid', kind: 'partition_key', position: 0 },
    { keyspace_name: 'shop', table_name: 'orders', column_name: 'status', type: 'text', kind: 'regular', position: -1 },
    { keyspace_name: 'shop', table_name: 'orders', column_name: 'attrs', type: 'map<text, text>', kind: 'regular', position: -1 },
  ],
  indexes: [
    { keyspace_name: 'shop', table_name: 'orders', index_name: 'orders_status_idx', kind: 'COMPOSITES', options: { target: 'status' } },
    { keyspace_name: 'shop', table_name: 'users', index_name: 'users_email_idx', kind: 'COMPOSITES', options: { target: 'email' } },
  ],
};

describe('index routes', () => {
  const app = createApp();
  let execute: ReturnType<typeof vi.fn>;
  let local: Record<string, unknown>;

  /** The statements run, without the schema and system.local lookups. */
  const ran = () =>
    execute.mock.calls.map((c) => String(c[0])).filter((q) => !q.includes('system_schema.') && !q.includes('system.local'));

  const connect = (profile: Partial<ConnectionProfile> = {}) => {
    execute = vi.fn(async (query: string, params: unknown[] = []) => {
      if (query.includes('system.local')) return { rows: [local] };
      const table = /FROM system_schema\.(\w+)/.exec(query)?.[1];
      if (!table) return { rows: [] };
      const [keyspace, name] = params;
      return {
        rows: (SCHEMA[table] ?? []).filter(
          (r) => r.keyspace_name === keyspace && (name === undefined || (r.table_name ?? r.view_name) === name),
        ),
      };
    });
    const client = {
      execute,
      metadata: { checkSchemaAgreement: vi.fn().mockResolvedValue(true) },
      options: { protocolOptions: { maxSchemaAgreementWaitSeconds: 0 } },
      shutdown: vi.fn().mockResolvedValue(undefined),
    } as unknown as Client;
    runWithSession(SESSION, () =>
      setActive({ client, profile: { ...DEFAULT_PROFILE, name: 'dev', ...profile }, keyspace: 'shop' }),
    );
  };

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

  const INDEXES = '/api/schema/keyspaces/shop/tables/orders/indexes';

  beforeEach(() => {
    local = { key: 'local', release_version: '5.0.2' };
    connect();
  });
  afterEach(() => closeAllSessions());

  describe('GET /capabilities', () => {
    it('reports the version and SAI support of Apache Cassandra', async () => {
      expect((await call('GET', '/api/schema/capabilities')).json).toEqual({
        ok: true,
        data: { releaseVersion: '5.0.2', dseVersion: null, sai: true },
      });
      local = { release_version: '4.1.3' };
      expect((await call('GET', '/api/schema/capabilities')).json.data).toEqual({
        releaseVersion: '4.1.3',
        dseVersion: null,
        sai: false,
      });
    });

    it('goes by dse_version on DataStax Enterprise', async () => {
      local = { release_version: '4.0.0.6816', dse_version: '6.8.40' };
      expect((await call('GET', '/api/schema/capabilities')).json.data).toEqual({
        releaseVersion: '4.0.0.6816',
        dseVersion: '6.8.40',
        sai: true,
      });
    });
  });

  describe('POST .../indexes', () => {
    it('creates a secondary index on a map\'s keys', async () => {
      const { status, json } = await call('POST', INDEXES, { column: 'attrs', target: 'keys', kind: 'secondary' });

      expect(status).toBe(200);
      expect(json.data).toMatchObject({ success: true, schemaAgreement: true });
      expect(ran()).toEqual(['CREATE INDEX ON "shop"."orders" (KEYS("attrs"))']);
    });

    it('creates an SAI index where the cluster supports it', async () => {
      await call('POST', INDEXES, { column: 'attrs', kind: 'sai', name: 'orders_attrs_idx' });
      expect(ran()).toEqual([`CREATE CUSTOM INDEX "orders_attrs_idx" ON "shop"."orders" (VALUES("attrs")) USING 'StorageAttachedIndex'`]);
    });

    it('refuses SAI with a clear message on a cluster that does not support it', async () => {
      local = { release_version: '4.1.3' };
      const { status, json } = await call('POST', INDEXES, { column: 'attrs', kind: 'sai' });

      expect(status).toBe(400);
      expect(json).toEqual({
        ok: false,
        message: 'SAI indexes need Cassandra 5.0 or later (or DSE 6.8 or later); this cluster runs 4.1.3. Create a secondary index instead.',
      });
      expect(ran()).toEqual([]);
    });

    it('names the DSE version when DSE is too old', async () => {
      local = { release_version: '4.0.0.684', dse_version: '6.7.15' };
      const { json } = await call('POST', INDEXES, { column: 'attrs', kind: 'sai' });
      expect(json.message).toMatch(/this cluster runs DSE 6\.7\.15\./);
    });

    it('refuses an invalid index with 400, a malformed body with 400 and an unknown table with 404', async () => {
      const duplicate = await call('POST', INDEXES, { column: 'status', kind: 'secondary' });
      expect(duplicate).toEqual({ status: 400, json: { ok: false, message: '"status" is already indexed by orders_status_idx' } });
      expect((await call('POST', INDEXES, { column: 'status', kind: 'bitmap' })).status).toBe(400);
      expect((await call('POST', '/api/schema/keyspaces/shop/tables/nope/indexes', { column: 'x', kind: 'secondary' })).status).toBe(404);
      expect(ran()).toEqual([]);
    });
  });

  describe('DELETE .../indexes/:name', () => {
    it("drops one of the table's indexes", async () => {
      const { json } = await call('DELETE', `${INDEXES}/orders_status_idx`);
      expect(json.data).toMatchObject({ success: true });
      expect(ran()).toEqual(['DROP INDEX "shop"."orders_status_idx"']);
    });

    it("answers 404 for an index the table doesn't have, and never drops another table's", async () => {
      const { status, json } = await call('DELETE', `${INDEXES}/users_email_idx`);
      expect(status).toBe(404);
      expect(json.message).toBe('Table shop.orders has no index users_email_idx.');

      const quiet = await call('DELETE', `${INDEXES}/users_email_idx?ifExists=true`);
      expect(quiet.json.data).toEqual({ success: true, statements: [], schemaAgreement: true });
      expect(ran()).toEqual([]);
    });
  });

  it.each([
    ['POST', INDEXES, { column: 'attrs', kind: 'secondary' }],
    ['DELETE', `${INDEXES}/orders_status_idx`, undefined],
  ])('refuses %s for a read-only profile with 403, running nothing', async (method, url, body) => {
    closeAllSessions();
    connect({ read_only: true });
    expect((await call(method, url, body)).status).toBe(403);
    expect(ran()).toEqual([]);
  });

  it('refuses index changes in a system keyspace with 403', async () => {
    const { status } = await call('POST', '/api/schema/keyspaces/system_auth/tables/roles/indexes', {
      column: 'role',
      kind: 'secondary',
    });
    expect(status).toBe(403);
    expect(ran()).toEqual([]);
  });
});
