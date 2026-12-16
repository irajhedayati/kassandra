/**
 * /api/schema routes for the schema objects, through the Express app.
 * Cassandra is a fake client answering by the system_schema table queried.
 */
import http from 'node:http';
import { Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'cassandra-driver';
import { DEFAULT_PROFILE } from '@kassandra/shared';
import { createApp } from '../app.js';
import { closeAllSessions, runWithSession, SESSION_HEADER, setActive } from '../cassandra/state.js';

const SESSION = 'schema-objects-test';

describe('/api/schema objects', () => {
  const app = createApp();
  let rows: Partial<Record<string, Record<string, unknown>[]>>;

  beforeEach(() => {
    rows = {
      keyspaces: [
        { keyspace_name: 'shop', durable_writes: true, replication: new Map([['class', 'SimpleStrategy'], ['replication_factor', '1']]) },
        {
          keyspace_name: 'empty',
          durable_writes: false,
          replication: new Map([
            ['class', 'org.apache.cassandra.locator.SimpleStrategy'],
            ['replication_factor', '1'],
          ]),
        },
      ],
      tables: [{ keyspace_name: 'shop', table_name: 'orders' }],
    };
    const execute = vi.fn(async (query: string, params: unknown[] = []) => {
      const table = /FROM system_schema\.(\w+)/.exec(query)?.[1] ?? '';
      // Answer like Cassandra: only the rows of the keyspace (and table or view) asked for.
      const [keyspace, name] = params;
      return {
        rows: (rows[table] ?? []).filter(
          (r) =>
            (keyspace === undefined || (r.keyspace_name ?? keyspace) === keyspace) &&
            (name === undefined || (r.table_name ?? r.view_name ?? name) === name),
        ),
      };
    });
    const client = { execute, shutdown: vi.fn().mockResolvedValue(undefined) } as unknown as Client;
    runWithSession(SESSION, () => setActive({ client, profile: { ...DEFAULT_PROFILE, name: 'dev' }, keyspace: null }));
  });

  afterEach(() => closeAllSessions());

  // Sandboxes may forbid listening sockets, so feed the app a fake request and capture the response.
  const get = (url: string) =>
    new Promise<{ status: number; json: any }>((resolve) => {
      const req = new http.IncomingMessage(new Socket());
      req.method = 'GET';
      req.url = url;
      req.headers = { [SESSION_HEADER]: SESSION };
      req.push(null);
      const res = new http.ServerResponse(req);
      res.end = ((chunk?: unknown) => {
        resolve({ status: res.statusCode, json: chunk ? JSON.parse(String(chunk)) : undefined });
        return res;
      }) as typeof res.end;
      (app as unknown as http.RequestListener)(req, res);
    });

  const shopObjects = () => {
    rows.views = [
      {
        keyspace_name: 'shop',
        view_name: 'orders_by_status',
        base_table_name: 'orders',
        include_all_columns: false,
        where_clause: 'status IS NOT NULL AND id IS NOT NULL',
      },
    ];
    rows.columns = [
      { keyspace_name: 'shop', table_name: 'orders', column_name: 'id', type: 'uuid', kind: 'partition_key', position: 0 },
      { keyspace_name: 'shop', table_name: 'orders', column_name: 'status', type: 'text', kind: 'regular', position: -1 },
      { keyspace_name: 'shop', table_name: 'orders_by_status', column_name: 'status', type: 'text', kind: 'partition_key', position: 0 },
      { keyspace_name: 'shop', table_name: 'orders_by_status', column_name: 'id', type: 'uuid', kind: 'clustering', position: 0 },
    ];
    rows.indexes = [
      { keyspace_name: 'shop', table_name: 'orders', index_name: 'orders_status', kind: 'COMPOSITES', options: { target: 'status' } },
    ];
    rows.types = [
      { keyspace_name: 'shop', type_name: 'address', field_names: ['street'], field_types: ['text'] },
    ];
    rows.functions = [
      {
        keyspace_name: 'shop',
        function_name: 'twice',
        argument_names: ['x'],
        argument_types: ['int'],
        return_type: 'int',
        language: 'java',
        body: 'return x * 2;',
        called_on_null_input: false,
      },
    ];
    rows.aggregates = [
      {
        keyspace_name: 'shop',
        aggregate_name: 'total',
        argument_types: ['int'],
        return_type: 'int',
        state_func: 'plus',
        state_type: 'int',
        final_func: null,
        initcond: '0',
      },
    ];
  };

  describe('GET /api/schema/keyspaces/:keyspace/objects', () => {
    it("returns the keyspace's views, types, functions and aggregates", async () => {
      shopObjects();

      const { status, json } = await get('/api/schema/keyspaces/shop/objects');

      expect(status).toBe(200);
      expect(json.ok).toBe(true);
      expect(json.data.views).toEqual([
        expect.objectContaining({ name: 'orders_by_status', baseTable: 'orders', includeAllColumns: false }),
      ]);
      expect(json.data.views[0].columns.map((c: { name: string }) => c.name)).toEqual(['status', 'id']);
      expect(json.data).toMatchObject({ replication: { class: 'SimpleStrategy', replication_factor: '1' }, durableWrites: true });
      expect(json.data.types).toEqual([
        expect.objectContaining({ name: 'address', fields: [{ name: 'street', type: 'text' }], usedBy: [] }),
      ]);
      expect(json.data.functions).toEqual([
        expect.objectContaining({ signature: 'twice(int)', calledOnNullInput: false, language: 'java' }),
      ]);
      expect(json.data.aggregates).toEqual([
        expect.objectContaining({ signature: 'total(int)', stateFunction: 'plus', initialCondition: '0' }),
      ]);
    });

    it('returns empty lists for a keyspace without these objects', async () => {
      shopObjects();

      const { status, json } = await get('/api/schema/keyspaces/empty/objects');

      expect(status).toBe(200);
      expect(json).toEqual({
        ok: true,
        data: {
          replication: { class: 'org.apache.cassandra.locator.SimpleStrategy', replication_factor: '1' },
          durableWrites: false,
          views: [],
          types: [],
          functions: [],
          aggregates: [],
        },
      });
    });

    it('answers 404 for an unknown keyspace', async () => {
      const { status, json } = await get('/api/schema/keyspaces/nope/objects');

      expect(status).toBe(404);
      expect(json).toEqual({ ok: false, message: 'Keyspace nope not found.' });
    });
  });

  describe('GET /api/schema/keyspaces/:keyspace/tables/:table', () => {
    it("adds the table's indexes and the views built on it", async () => {
      shopObjects();

      const { json } = await get('/api/schema/keyspaces/shop/tables/orders');

      expect(json.data.columns.map((c: { name: string }) => c.name)).toEqual(['id', 'status']);
      expect(json.data.indexes).toEqual([
        expect.objectContaining({
          name: 'orders_status',
          table: 'orders',
          implementation: 'secondary',
          column: 'status',
          cql: 'CREATE INDEX orders_status ON shop.orders (status);',
        }),
      ]);
      expect(json.data.views.map((v: { name: string }) => v.name)).toEqual(['orders_by_status']);
    });

    it('has empty lists for a table without indexes or views', async () => {
      rows.columns = [
        { keyspace_name: 'shop', table_name: 'plain', column_name: 'k', type: 'int', kind: 'partition_key', position: 0 },
      ];

      const { json } = await get('/api/schema/keyspaces/shop/tables/plain');

      expect(json.data).toMatchObject({ keyspace: 'shop', table_name: 'plain', indexes: [], views: [] });
    });
  });

  it('GET .../tables/:view/cql describes a materialized view', async () => {
    shopObjects();

    const { status, json } = await get('/api/schema/keyspaces/shop/tables/orders_by_status/cql');

    expect(status).toBe(200);
    expect(json.data.cql).toBe(
      [
        'CREATE MATERIALIZED VIEW shop.orders_by_status AS',
        '    SELECT status, id',
        '    FROM shop.orders',
        '    WHERE status IS NOT NULL AND id IS NOT NULL',
        '    PRIMARY KEY (status, id)',
        '    WITH CLUSTERING ORDER BY (id ASC);',
      ].join('\n'),
    );
  });
});
