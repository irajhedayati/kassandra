/**
 * The schema change routes (ALTER, TRUNCATE, DROP), through the Express app.
 * Cassandra is a fake client that answers system_schema lookups from
 * fixtures and records the other statements; the configuration is a
 * temporary file-backed one, so the column metadata and favorites that the
 * routes keep in step are real.
 */
import fs from 'node:fs';
import http from 'node:http';
import { Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'cassandra-driver';
import { DEFAULT_PROFILE, type ConnectionProfile } from '@kassandra/shared';
import { createApp } from '../app.js';
import { closeAllSessions, runWithSession, SESSION_HEADER, setActive } from '../cassandra/state.js';
import {
  addFavoriteKeyspace,
  getFavoriteKeyspaces,
  getTableMetadata,
  setColumnMetadata,
  upsertProfile,
} from '../config/store.js';

const SESSION = 'schema-changes-test';

type Rows = Record<string, Record<string, unknown>[]>;

/** shop.orders (customer_id, placed_at) with total and notes; shop.events (id) with its view events_by_day. */
const schemaRows = (): Rows => ({
  keyspaces: [{ keyspace_name: 'shop' }],
  columns: [
    { keyspace_name: 'shop', table_name: 'orders', column_name: 'customer_id', type: 'uuid', kind: 'partition_key', position: 0 },
    { keyspace_name: 'shop', table_name: 'orders', column_name: 'placed_at', type: 'timestamp', kind: 'clustering', position: 0 },
    { keyspace_name: 'shop', table_name: 'orders', column_name: 'total', type: 'decimal', kind: 'regular', position: -1 },
    { keyspace_name: 'shop', table_name: 'orders', column_name: 'notes', type: 'text', kind: 'regular', position: -1 },
    { keyspace_name: 'shop', table_name: 'events', column_name: 'id', type: 'uuid', kind: 'partition_key', position: 0 },
    { keyspace_name: 'shop', table_name: 'events', column_name: 'day', type: 'date', kind: 'regular', position: -1 },
    { keyspace_name: 'shop', table_name: 'events_by_day', column_name: 'day', type: 'date', kind: 'partition_key', position: 0 },
    { keyspace_name: 'shop', table_name: 'events_by_day', column_name: 'id', type: 'uuid', kind: 'clustering', position: 0 },
  ],
  views: [
    {
      keyspace_name: 'shop',
      view_name: 'events_by_day',
      base_table_name: 'events',
      include_all_columns: true,
      where_clause: 'day IS NOT NULL AND id IS NOT NULL',
    },
  ],
});

describe('schema change routes', () => {
  const app = createApp();
  let dir: string;
  let execute: ReturnType<typeof vi.fn>;
  let checkSchemaAgreement: ReturnType<typeof vi.fn>;
  /** A statement matching this fails, as Cassandra would refuse it. */
  let failOn: RegExp | null;

  /** The DDL the fake client was asked to run, without the schema lookups. */
  const ran = () => execute.mock.calls.map((c) => String(c[0])).filter((q) => !q.includes('system_schema.'));

  const connect = (profile: Partial<ConnectionProfile> = {}, agreementWaitSeconds = 0) => {
    const rows = schemaRows();
    execute = vi.fn(async (query: string, params: unknown[] = []) => {
      const table = /FROM system_schema\.(\w+)/.exec(query)?.[1];
      if (!table) {
        if (failOn?.test(query)) throw new Error(`Invalid query: ${query}`);
        return { rows: [] };
      }
      const [keyspace, name] = params;
      return {
        rows: (rows[table] ?? []).filter(
          (r) =>
            (keyspace === undefined || r.keyspace_name === keyspace) &&
            (name === undefined || (r.table_name ?? r.view_name) === name),
        ),
      };
    });
    const client = {
      execute,
      metadata: { checkSchemaAgreement },
      options: { protocolOptions: { maxSchemaAgreementWaitSeconds: agreementWaitSeconds } },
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

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kassandra-schema-changes-'));
    process.env.KASSANDRA_HOME = dir;
    delete process.env.KASSANDRA_STORAGE;
    await upsertProfile({ ...DEFAULT_PROFILE, name: 'dev' });
    await upsertProfile({ ...DEFAULT_PROFILE, name: 'prod' });
    failOn = null;
    checkSchemaAgreement = vi.fn().mockResolvedValue(true);
    connect();
  });

  afterEach(async () => {
    await closeAllSessions();
    delete process.env.KASSANDRA_HOME;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const applied = (...cql: string[]) => ({
    success: true,
    statements: cql.map((c) => ({ cql: c, status: 'applied' })),
    schemaAgreement: true,
  });

  describe('PATCH /keyspaces/:keyspace', () => {
    it('alters the replication and durable writes, and waits for schema agreement', async () => {
      const { status, json } = await call('PATCH', '/api/schema/keyspaces/shop', {
        replication: { strategy: 'NetworkTopologyStrategy', datacenters: { dc1: 3 } },
        durableWrites: false,
      });

      const cql = `ALTER KEYSPACE "shop" WITH REPLICATION = {'class': 'NetworkTopologyStrategy', 'dc1': 3} AND DURABLE_WRITES = false`;
      expect(status).toBe(200);
      expect(json).toEqual({ ok: true, data: applied(cql) });
      expect(ran()).toEqual([cql]);
      expect(checkSchemaAgreement).toHaveBeenCalled();
    });

    it('refuses an invalid body or change with 400, running nothing', async () => {
      const wrongType = await call('PATCH', '/api/schema/keyspaces/shop', { durableWrites: 'no' });
      expect(wrongType.status).toBe(400);
      expect(wrongType.json.message).toMatch(/^durableWrites: /);

      const nothing = await call('PATCH', '/api/schema/keyspaces/shop', {});
      expect(nothing).toEqual({ status: 400, json: { ok: false, message: 'Change the replication or durable writes' } });

      const badFactor = await call('PATCH', '/api/schema/keyspaces/shop', {
        replication: { strategy: 'SimpleStrategy', replicationFactor: 0 },
      });
      expect(badFactor.json).toEqual({ ok: false, message: 'Replication factor must be a whole number of at least 1' });
      expect(ran()).toEqual([]);
    });
  });

  describe('DELETE /keyspaces/:keyspace', () => {
    it("drops the keyspace and forgets its favorite and metadata, for the connected profile only", async () => {
      await addFavoriteKeyspace('dev', 'shop');
      await addFavoriteKeyspace('dev', 'other');
      await addFavoriteKeyspace('prod', 'shop');
      await setColumnMetadata('dev', 'shop', 'orders', 'notes', { hide: true });
      await setColumnMetadata('dev', 'other', 'orders', 'notes', { hide: true });
      await setColumnMetadata('prod', 'shop', 'orders', 'notes', { hide: true });

      const { json } = await call('DELETE', '/api/schema/keyspaces/shop?ifExists=true');

      expect(json.data).toEqual(applied('DROP KEYSPACE IF EXISTS "shop"'));
      expect(await getFavoriteKeyspaces('dev')).toEqual(['other']);
      expect(await getFavoriteKeyspaces('prod')).toEqual(['shop']);
      expect(await getTableMetadata('dev', 'shop', 'orders')).toEqual({});
      expect(await getTableMetadata('dev', 'other', 'orders')).toEqual({ notes: { hide: true } });
      expect(await getTableMetadata('prod', 'shop', 'orders')).toEqual({ notes: { hide: true } });
    });

    it("keeps the favorite and metadata when Cassandra refuses the drop", async () => {
      await addFavoriteKeyspace('dev', 'shop');
      failOn = /^DROP KEYSPACE/;

      const { status, json } = await call('DELETE', '/api/schema/keyspaces/shop');

      expect(status).toBe(200);
      expect(json.data).toEqual({
        success: false,
        statements: [{ cql: 'DROP KEYSPACE "shop"', status: 'failed', error: 'Invalid query: DROP KEYSPACE "shop"' }],
        schemaAgreement: true,
        message: 'Invalid query: DROP KEYSPACE "shop"',
      });
      expect(await getFavoriteKeyspaces('dev')).toEqual(['shop']);
      // Nothing was applied, so there is nothing to agree on.
      expect(checkSchemaAgreement).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /keyspaces/:keyspace/tables/:table', () => {
    it('runs one statement per change, and moves or drops the column metadata with them', async () => {
      await setColumnMetadata('dev', 'shop', 'orders', 'notes', { hide: true });
      await setColumnMetadata('dev', 'shop', 'orders', 'placed_at', { display_type: 'JSON' });
      await setColumnMetadata('dev', 'shop', 'orders', 'total', { hide: false });

      const { status, json } = await call('PATCH', '/api/schema/keyspaces/shop/tables/orders', {
        changes: [
          { kind: 'add_column', name: 'coupon', type: 'text' },
          { kind: 'drop_column', name: 'notes' },
          { kind: 'rename_column', from: 'placed_at', to: 'ordered_at' },
          { kind: 'options', options: { comment: 'Orders', gcGraceSeconds: 3600 } },
        ],
      });

      const statements = [
        'ALTER TABLE "shop"."orders" ADD "coupon" text',
        'ALTER TABLE "shop"."orders" DROP "notes"',
        'ALTER TABLE "shop"."orders" RENAME "placed_at" TO "ordered_at"',
        `ALTER TABLE "shop"."orders" WITH comment = 'Orders' AND gc_grace_seconds = 3600`,
      ];
      expect(status).toBe(200);
      expect(json.data).toEqual(applied(...statements));
      expect(ran()).toEqual(statements);
      expect(await getTableMetadata('dev', 'shop', 'orders')).toEqual({
        total: { hide: false },
        ordered_at: { display_type: 'JSON' },
      });
    });

    it('refuses an invalid change with 400, running nothing', async () => {
      const { status, json } = await call('PATCH', '/api/schema/keyspaces/shop/tables/orders', {
        changes: [
          { kind: 'add_column', name: 'coupon', type: 'text' },
          { kind: 'drop_column', name: 'placed_at' },
        ],
      });

      expect(status).toBe(400);
      expect(json).toEqual({
        ok: false,
        message: "Change 2: Key column \"placed_at\" can't be dropped: it is part of the primary key",
      });
      expect(ran()).toEqual([]);
    });

    it('refuses a malformed change with 400', async () => {
      const { status } = await call('PATCH', '/api/schema/keyspaces/shop/tables/orders', {
        changes: [{ kind: 'retype_column', name: 'total', type: 'int' }],
      });
      expect(status).toBe(400);
    });

    it('stops at a statement Cassandra refuses, skipping the rest and keeping their metadata', async () => {
      await setColumnMetadata('dev', 'shop', 'orders', 'notes', { hide: true });
      failOn = /DROP "notes"/;

      const { json } = await call('PATCH', '/api/schema/keyspaces/shop/tables/orders', {
        changes: [
          { kind: 'add_column', name: 'coupon', type: 'text' },
          { kind: 'drop_column', name: 'notes' },
          { kind: 'rename_column', from: 'placed_at', to: 'ordered_at' },
        ],
      });

      expect(json.data).toEqual({
        success: false,
        statements: [
          { cql: 'ALTER TABLE "shop"."orders" ADD "coupon" text', status: 'applied' },
          {
            cql: 'ALTER TABLE "shop"."orders" DROP "notes"',
            status: 'failed',
            error: 'Invalid query: ALTER TABLE "shop"."orders" DROP "notes"',
          },
          { cql: 'ALTER TABLE "shop"."orders" RENAME "placed_at" TO "ordered_at"', status: 'skipped' },
        ],
        schemaAgreement: true,
        message: 'Invalid query: ALTER TABLE "shop"."orders" DROP "notes"',
      });
      expect(await getTableMetadata('dev', 'shop', 'orders')).toEqual({ notes: { hide: true } });
    });

    it('answers 404 for an unknown table', async () => {
      const { status, json } = await call('PATCH', '/api/schema/keyspaces/shop/tables/nope', {
        changes: [{ kind: 'options', options: { comment: 'x' } }],
      });
      expect(status).toBe(404);
      expect(json).toEqual({ ok: false, message: 'Table shop.nope not found.' });
    });
  });

  describe('POST /keyspaces/:keyspace/tables/:table/truncate', () => {
    it('truncates the table', async () => {
      const { json } = await call('POST', '/api/schema/keyspaces/shop/tables/orders/truncate');
      expect(json.data).toEqual(applied('TRUNCATE TABLE "shop"."orders"'));
    });

    it('refuses a materialized view with 400', async () => {
      const { status, json } = await call('POST', '/api/schema/keyspaces/shop/tables/events_by_day/truncate');
      expect(status).toBe(400);
      expect(json.message).toBe(
        'events_by_day is a materialized view: truncate its base table events instead, which empties the view too',
      );
      expect(ran()).toEqual([]);
    });
  });

  describe('DELETE /keyspaces/:keyspace/tables/:table', () => {
    it("drops the table and deletes its column metadata", async () => {
      await setColumnMetadata('dev', 'shop', 'orders', 'notes', { hide: true });
      await setColumnMetadata('dev', 'shop', 'events', 'day', { hide: true });

      const { json } = await call('DELETE', '/api/schema/keyspaces/shop/tables/orders');

      expect(json.data).toEqual(applied('DROP TABLE "shop"."orders"'));
      expect(await getTableMetadata('dev', 'shop', 'orders')).toEqual({});
      expect(await getTableMetadata('dev', 'shop', 'events')).toEqual({ day: { hide: true } });
    });

    it('takes IF EXISTS, and refuses a table that still has views', async () => {
      expect((await call('DELETE', '/api/schema/keyspaces/shop/tables/orders?ifExists=true')).json.data.statements[0].cql).toBe(
        'DROP TABLE IF EXISTS "shop"."orders"',
      );

      const { status, json } = await call('DELETE', '/api/schema/keyspaces/shop/tables/events');
      expect(status).toBe(400);
      expect(json.message).toBe('events has materialized views (events_by_day): drop them before the table');
    });
  });

  describe('schema agreement', () => {
    it('reports when the nodes did not agree in time', async () => {
      checkSchemaAgreement.mockResolvedValue(false);

      const { json } = await call('POST', '/api/schema/keyspaces/shop/tables/orders/truncate');

      expect(json.data).toMatchObject({ success: true, schemaAgreement: false });
      expect(json.data.message).toMatch(/^The change was made, but the nodes didn't agree on the schema within 0 s/);
    });

    it('asks again until they agree', async () => {
      closeAllSessions();
      connect({}, 2);
      checkSchemaAgreement.mockResolvedValueOnce(false).mockResolvedValue(true);

      const { json } = await call('POST', '/api/schema/keyspaces/shop/tables/orders/truncate');

      expect(json.data).toMatchObject({ success: true, schemaAgreement: true });
      expect(checkSchemaAgreement).toHaveBeenCalledTimes(2);
    });
  });

  const everyChange: [string, string, unknown?][] = [
    ['PATCH', '/api/schema/keyspaces/KS', { durableWrites: true }],
    ['DELETE', '/api/schema/keyspaces/KS'],
    ['PATCH', '/api/schema/keyspaces/KS/tables/orders', { changes: [{ kind: 'options', options: { comment: 'x' } }] }],
    ['POST', '/api/schema/keyspaces/KS/tables/orders/truncate'],
    ['DELETE', '/api/schema/keyspaces/KS/tables/orders'],
  ];

  it.each(everyChange)('refuses %s %s for a read-only profile with 403, running nothing', async (method, url, body) => {
    closeAllSessions();
    connect({ read_only: true });

    const { status, json } = await call(method, url.replace('KS', 'shop'), body);

    expect(status).toBe(403);
    expect(json.ok).toBe(false);
    expect(ran()).toEqual([]);
  });

  it.each(everyChange)('refuses %s %s for a system keyspace with 403, running nothing', async (method, url, body) => {
    const { status, json } = await call(method, url.replace('KS', 'system_auth'), body);

    expect(status).toBe(403);
    expect(json).toEqual({
      ok: false,
      message: "system_auth is one of Cassandra's system keyspaces, which Kassandra doesn't change.",
    });
    expect(ran()).toEqual([]);
  });
});
