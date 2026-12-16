/**
 * Materialized views through the Express app: listed with the tables,
 * browsable like a table, and refused (400) by the write routes. Cassandra is
 * a fake client that answers system_schema lookups and records the other CQL.
 */
import http from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'cassandra-driver';
import { DEFAULT_PROFILE, type ConnectionProfile } from '@kassandra/shared';
import { createApp } from '../app.js';
import { closeAllSessions, runWithSession, SESSION_HEADER, setActive } from '../cassandra/state.js';

const SESSION = 'views-test';

/** `shop.users (id uuid PRIMARY KEY, email text)` and its view `shop.users_by_email`. */
const SCHEMA: Record<string, Record<string, unknown>[]> = {
  tables: [{ keyspace_name: 'shop', table_name: 'users' }],
  views: [
    {
      keyspace_name: 'shop',
      view_name: 'users_by_email',
      base_table_name: 'users',
      include_all_columns: true,
      where_clause: 'email IS NOT NULL AND id IS NOT NULL',
    },
  ],
  columns: [
    { table_name: 'users', column_name: 'id', type: 'uuid', kind: 'partition_key', position: 0 },
    { table_name: 'users', column_name: 'email', type: 'text', kind: 'regular', position: -1 },
    { table_name: 'users_by_email', column_name: 'email', type: 'text', kind: 'partition_key', position: 0 },
    { table_name: 'users_by_email', column_name: 'id', type: 'uuid', kind: 'clustering', position: 0 },
  ],
};

describe('materialized views', () => {
  const app = createApp();
  let execute: ReturnType<typeof vi.fn>;

  /** CQL the fake client was asked to run, without the schema lookups. */
  const executed = () => execute.mock.calls.map((c) => String(c[0])).filter((q) => !q.includes('system_schema.'));

  const connect = (profile: Partial<ConnectionProfile> = {}) => {
    execute = vi.fn(async (query: string, params: unknown[] = []) => {
      const table = /FROM system_schema\.(\w+)/.exec(query)?.[1];
      if (!table) return { rows: [{ email: 'a@example.com', id: '1d0b5d70-bb2c-11f0-9a5c-3f1e2a6b7c8d' }] };
      const name = /(?:table_name|view_name) = \?/.test(query) ? params[1] : undefined;
      return {
        rows: (SCHEMA[table] ?? []).filter((r) => name === undefined || (r.table_name ?? r.view_name) === name),
      };
    });
    const client = { execute, shutdown: vi.fn().mockResolvedValue(undefined) } as unknown as Client;
    runWithSession(SESSION, () =>
      setActive({ client, profile: { ...DEFAULT_PROFILE, name: 'dev', ...profile }, keyspace: 'shop' }),
    );
  };

  // Sandboxes may forbid listening sockets, so feed the app a fake request and capture the response.
  const call = (method: string, url: string, body?: unknown) =>
    new Promise<{ status: number; json: any; text: string }>((resolve) => {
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
      const chunks: string[] = [];
      res.write = ((chunk: unknown) => {
        chunks.push(String(chunk));
        return true;
      }) as typeof res.write;
      res.end = ((chunk?: unknown) => {
        if (chunk) chunks.push(String(chunk));
        const text = chunks.join('');
        let json: any;
        try {
          json = text ? JSON.parse(text) : undefined;
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode, json, text });
        return res;
      }) as typeof res.end;
      (app as unknown as http.RequestListener)(req, res);
    });

  beforeEach(() => connect());
  afterEach(() => closeAllSessions());

  it('lists the views apart from the tables', async () => {
    const { json } = await call('GET', '/api/schema/keyspaces/shop/tables');
    expect(json).toEqual({ ok: true, data: { tables: ['users'], views: ['users_by_email'] } });
  });

  it("describes a view's definition in its schema, and not a table's", async () => {
    const view = await call('GET', '/api/schema/keyspaces/shop/tables/users_by_email');
    expect(view.json.data).toMatchObject({
      table_name: 'users_by_email',
      columns: [{ name: 'email' }, { name: 'id' }],
      view: {
        name: 'users_by_email',
        baseTable: 'users',
        whereClause: 'email IS NOT NULL AND id IS NOT NULL',
        includeAllColumns: true,
      },
    });

    expect(view.json.data).not.toHaveProperty('options');

    const table = await call('GET', '/api/schema/keyspaces/shop/tables/users');
    expect(table.json.data).not.toHaveProperty('view');
    expect(table.json.data.options).toEqual({
      comment: '',
      defaultTimeToLive: 0,
      gcGraceSeconds: 0,
      compaction: null,
      compression: null,
      caching: null,
    });
    expect(table.json.data.views.map((v: { name: string }) => v.name)).toEqual(['users_by_email']);
  });

  it('reads and exports a view like a table', async () => {
    const read = await call('POST', '/api/data/shop/users_by_email/rows', { pageSize: 10 });
    expect(read.status).toBe(200);
    expect(read.json).toMatchObject({ success: true, rows: [{ email: 'a@example.com' }] });

    const exported = await call('POST', '/api/data/shop/users_by_email/export', { format: 'CSV' });
    expect(exported.status).toBe(200);
    expect(exported.text).toContain('a@example.com');
    expect(executed()).toEqual(['SELECT * FROM "shop"."users_by_email"', 'SELECT * FROM "shop"."users_by_email"']);
  });

  it.each([
    ['POST', '/api/data/shop/users_by_email/rows/insert', { values: { email: 'b@example.com', id: '1d0b5d70-bb2c-11f0-9a5c-3f1e2a6b7c8d' } }, 'Inserting rows'],
    ['PUT', '/api/data/shop/users_by_email/rows', { keys: { email: 'a@example.com', id: '1d0b5d70-bb2c-11f0-9a5c-3f1e2a6b7c8d' }, updates: {} }, 'Updating rows'],
    ['DELETE', '/api/data/shop/users_by_email/rows', { keys: { email: 'a@example.com', id: '1d0b5d70-bb2c-11f0-9a5c-3f1e2a6b7c8d' } }, 'Deleting rows'],
  ])('refuses %s %s with 400, running nothing', async (method, url, body, action) => {
    const { status, json } = await call(method, url, body);

    expect(status).toBe(400);
    expect(json).toEqual({
      success: false,
      message: `${action} is not possible in shop.users_by_email: it is a materialized view, which Cassandra keeps in sync with its base table shop.users. Write to users instead.`,
    });
    expect(executed()).toEqual([]);
  });

  it('still writes to the base table', async () => {
    const { status } = await call('DELETE', '/api/data/shop/users/rows', {
      keys: { id: '1d0b5d70-bb2c-11f0-9a5c-3f1e2a6b7c8d' },
    });
    expect(status).toBe(200);
    expect(executed()).toEqual([expect.stringMatching(/^DELETE FROM "shop"\."users" /)]);
  });

  it('answers 403 rather than 400 for a read-only profile', async () => {
    closeAllSessions();
    connect({ read_only: true });

    const { status } = await call('DELETE', '/api/data/shop/users_by_email/rows', {
      keys: { email: 'a@example.com', id: '1d0b5d70-bb2c-11f0-9a5c-3f1e2a6b7c8d' },
    });
    expect(status).toBe(403);
  });
});
