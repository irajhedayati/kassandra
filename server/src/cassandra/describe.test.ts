import { describe, expect, it, vi } from 'vitest';
import { types, type Client as CassandraClient } from 'cassandra-driver';
import type { ColumnInfo, TableSchema } from '@kassandra/shared';
import { splitCqlStatements } from '@kassandra/shared';
import {
  cqlIdentifier,
  describeKeyspace,
  describeTable,
  renderCreateIndex,
  renderCreateKeyspace,
  renderCreateTable,
  type IndexRow,
} from './describe.js';

const col = (
  name: string,
  cql_type: string,
  kind: ColumnInfo['kind'] = 'regular',
  position = -1,
  clustering_order: ColumnInfo['clustering_order'] = 'ASC',
): ColumnInfo => ({ name, cql_type, kind, position, clustering_order });

/** system_schema.tables of a Cassandra 4.0 table, as the driver returns it (maps as Map, encoding: { map: Map }). */
const cassandra4Options = (): Record<string, unknown> => ({
  keyspace_name: 'shop',
  table_name: 'orders',
  additional_write_policy: '99p',
  bloom_filter_fp_chance: 0.01,
  caching: new Map([
    ['keys', 'ALL'],
    ['rows_per_partition', 'NONE'],
  ]),
  cdc: false,
  comment: "Customer's orders",
  compaction: new Map([
    ['class', 'org.apache.cassandra.db.compaction.SizeTieredCompactionStrategy'],
    ['max_threshold', '32'],
    ['min_threshold', '4'],
  ]),
  compression: new Map([
    ['chunk_length_in_kb', '16'],
    ['class', 'org.apache.cassandra.io.compress.LZ4Compressor'],
  ]),
  crc_check_chance: 1,
  default_time_to_live: 0,
  extensions: new Map(),
  flags: new Set(['compound']),
  gc_grace_seconds: 864000,
  id: types.Uuid.fromString('5a1c395e-b41f-11e5-9f22-ba0be0483c18'),
  max_index_interval: 2048,
  memtable_flush_period_in_ms: 0,
  min_index_interval: 128,
  read_repair: 'BLOCKING',
  speculative_retry: '99p',
});

const OPTIONS_4 = [
  "additional_write_policy = '99p'",
  'bloom_filter_fp_chance = 0.01',
  "caching = {'keys': 'ALL', 'rows_per_partition': 'NONE'}",
  'cdc = false',
  "comment = 'Customer''s orders'",
  "compaction = {'class': 'org.apache.cassandra.db.compaction.SizeTieredCompactionStrategy', 'max_threshold': '32', 'min_threshold': '4'}",
  "compression = {'chunk_length_in_kb': '16', 'class': 'org.apache.cassandra.io.compress.LZ4Compressor'}",
  'crc_check_chance = 1.0',
  'default_time_to_live = 0',
  'extensions = {}',
  'gc_grace_seconds = 864000',
  'max_index_interval = 2048',
  'memtable_flush_period_in_ms = 0',
  'min_index_interval = 128',
  "read_repair = 'BLOCKING'",
  "speculative_retry = '99p'",
];

/** Composite partition key, two clustering columns (one DESC), static, frozen collections and UDTs. */
const orders: TableSchema = {
  keyspace: 'shop',
  table_name: 'orders',
  columns: [
    col('customer_id', 'uuid', 'partition_key', 0),
    col('region', 'text', 'partition_key', 1),
    col('placed_at', 'timestamp', 'clustering', 0, 'DESC'),
    col('order_id', 'timeuuid', 'clustering', 1, 'ASC'),
    col('status', 'text', 'static'),
    col('items', 'frozen<list<frozen<item>>>'),
    col('tags', 'set<text>'),
    col('scores', 'map<text, int>'),
    col('billing', 'frozen<address>'),
    col('shipping', 'address'),
    col('total', 'frozen<"Money">'),
    col('Notes', 'text'),
    col('order', 'int'),
  ],
};

const ORDERS_TABLE = [
  'CREATE TABLE shop.orders (',
  '    customer_id uuid,',
  '    region text,',
  '    placed_at timestamp,',
  '    order_id timeuuid,',
  '    "Notes" text,',
  '    billing frozen<address>,',
  '    items frozen<list<frozen<item>>>,',
  '    "order" int,',
  '    scores map<text, int>,',
  '    shipping address,',
  '    status text static,',
  '    tags set<text>,',
  '    total frozen<"Money">,',
  '    PRIMARY KEY ((customer_id, region), placed_at, order_id)',
  ') WITH CLUSTERING ORDER BY (placed_at DESC, order_id ASC)',
  ...OPTIONS_4.map((o) => `    AND ${o}`),
].join('\n') + ';';

const ORDERS_INDEXES: IndexRow[] = [
  { index_name: 'orders_tags', kind: 'COMPOSITES', options: new Map([['target', 'values(tags)']]) },
  {
    index_name: 'Notes_Search',
    kind: 'CUSTOM',
    options: new Map([
      ['class_name', 'org.apache.cassandra.index.sasi.SASIIndex'],
      ['mode', 'CONTAINS'],
      ['target', '"Notes"'],
    ]),
  },
  {
    index_name: 'orders_scores',
    kind: 'CUSTOM',
    options: new Map([
      ['class_name', 'org.apache.cassandra.index.sai.StorageAttachedIndex'],
      ['target', 'entries(scores)'],
    ]),
  },
];

describe('cqlIdentifier', () => {
  it('leaves plain lower-case names unquoted', () => {
    expect(cqlIdentifier('customer_id')).toBe('customer_id');
    expect(cqlIdentifier('text')).toBe('text'); // a type name, but not reserved
  });

  it('quotes mixed case, reserved words and other characters', () => {
    expect(cqlIdentifier('Notes')).toBe('"Notes"');
    expect(cqlIdentifier('order')).toBe('"order"');
    expect(cqlIdentifier('1st')).toBe('"1st"');
    expect(cqlIdentifier('a-b')).toBe('"a-b"');
    expect(cqlIdentifier('say "hi"')).toBe('"say ""hi"""');
  });
});

describe('renderCreateKeyspace', () => {
  it('renders the replication map and durable writes', () => {
    expect(
      renderCreateKeyspace({
        keyspace_name: 'shop',
        durable_writes: true,
        replication: new Map([
          ['class', 'org.apache.cassandra.locator.NetworkTopologyStrategy'],
          ['dc1', '3'],
          ['dc2', '2'],
        ]),
      }),
    ).toBe(
      "CREATE KEYSPACE shop WITH replication = {'class': 'org.apache.cassandra.locator.NetworkTopologyStrategy', 'dc1': '3', 'dc2': '2'} AND durable_writes = true;",
    );
  });

  it('quotes a keyspace name that needs it, and keeps durable_writes = false', () => {
    expect(
      renderCreateKeyspace({
        keyspace_name: 'Shop',
        durable_writes: false,
        replication: { class: 'org.apache.cassandra.locator.SimpleStrategy', replication_factor: '1' },
      }),
    ).toBe(
      "CREATE KEYSPACE \"Shop\" WITH replication = {'class': 'org.apache.cassandra.locator.SimpleStrategy', 'replication_factor': '1'} AND durable_writes = false;",
    );
  });
});

describe('renderCreateTable', () => {
  it('renders keys, clustering order, static, frozen collections, UDTs and the options of Cassandra 4', () => {
    expect(renderCreateTable(orders, cassandra4Options())).toBe(ORDERS_TABLE);
  });

  it('appends the indexes, by name', () => {
    expect(renderCreateTable(orders, cassandra4Options(), ORDERS_INDEXES)).toBe(
      [
        ORDERS_TABLE,
        'CREATE CUSTOM INDEX "Notes_Search" ON shop.orders ("Notes") USING \'org.apache.cassandra.index.sasi.SASIIndex\' WITH OPTIONS = {\'mode\': \'CONTAINS\'};',
        "CREATE CUSTOM INDEX orders_scores ON shop.orders (entries(scores)) USING 'org.apache.cassandra.index.sai.StorageAttachedIndex';",
        'CREATE INDEX orders_tags ON shop.orders (values(tags));',
      ].join('\n\n'),
    );
  });

  it('writes a lone partition key inline, without CLUSTERING ORDER BY', () => {
    const users: TableSchema = {
      keyspace: 'shop',
      table_name: 'users',
      columns: [col('id', 'uuid', 'partition_key', 0), col('name', 'text')],
    };
    expect(renderCreateTable(users, { keyspace_name: 'shop', table_name: 'users', comment: '' })).toBe(
      "CREATE TABLE shop.users (\n    id uuid PRIMARY KEY,\n    name text\n) WITH comment = '';",
    );
  });

  it('keeps a single partition key unparenthesised next to clustering columns', () => {
    const events: TableSchema = {
      keyspace: 'Shop',
      table_name: 'Events',
      columns: [col('day', 'date', 'partition_key', 0), col('at', 'timestamp', 'clustering', 0), col('hits', 'counter')],
    };
    expect(renderCreateTable(events, {})).toBe(
      'CREATE TABLE "Shop"."Events" (\n    day date,\n    at timestamp,\n    hits counter,\n    PRIMARY KEY (day, at)\n) WITH CLUSTERING ORDER BY (at ASC);',
    );
  });

  it('renders the options Cassandra 5 adds, and skips null ones', () => {
    const cql = renderCreateTable(orders, {
      ...cassandra4Options(),
      allow_auto_snapshot: true,
      incremental_backups: true,
      memtable: 'default',
      transactional_mode: null,
    });
    expect(cql).toContain('\n    AND allow_auto_snapshot = true\n    AND bloom_filter_fp_chance = 0.01');
    expect(cql).toContain("\n    AND incremental_backups = true\n    AND max_index_interval = 2048");
    expect(cql).toContain("\n    AND memtable = 'default'\n    AND memtable_flush_period_in_ms = 0");
    expect(cql).not.toContain('transactional_mode');
  });

  it('never renders the id or flags, and writes blobs in extensions as hex', () => {
    const cql = renderCreateTable(orders, {
      ...cassandra4Options(),
      extensions: new Map([['owner', Buffer.from('team-a')]]),
    });
    expect(cql).not.toMatch(/\bid =|flags =/);
    expect(cql).toContain(`extensions = {'owner': 0x${Buffer.from('team-a').toString('hex')}}`);
  });

  it('parses with the CQL statement splitter: the table, then each index', () => {
    const statements = splitCqlStatements(renderCreateTable(orders, cassandra4Options(), ORDERS_INDEXES));
    expect(statements.map((s) => s.command)).toEqual(['CREATE', 'CREATE', 'CREATE', 'CREATE']);
    expect(statements[0]!.text).toBe(ORDERS_TABLE.slice(0, -1));
    expect(statements[1]!.text).toMatch(/^CREATE CUSTOM INDEX "Notes_Search"/);
  });
});

describe('renderCreateIndex', () => {
  it('renders a custom index without a class name or options', () => {
    expect(
      renderCreateIndex('ks', 't', { index_name: 'i', kind: 'CUSTOM', options: { target: 'v' } }),
    ).toBe('CREATE CUSTOM INDEX i ON ks.t (v);');
  });
});

type Rows = Partial<
  Record<'keyspaces' | 'tables' | 'columns' | 'indexes' | 'views' | 'types' | 'functions' | 'aggregates', unknown[]>
>;

/**
 * A client whose execute() answers by the table queried; rows with a
 * `table_name` / `view_name` only match a query for that name, as Cassandra
 * would filter them.
 */
function fakeClient(rows: Rows) {
  const execute = vi.fn(async (query: string, params: unknown[] = []) => {
    const table = /FROM system_schema\.(\w+)/.exec(query)?.[1] as keyof Rows;
    const name = /(?:table_name|view_name) = \?/.test(query) ? params[1] : undefined;
    const matching = (rows[table] ?? []).filter((r) => {
      const row = r as { table_name?: string; view_name?: string };
      return name === undefined || (row.table_name ?? row.view_name ?? name) === name;
    });
    return { rows: matching };
  });
  return { client: { execute } as unknown as CassandraClient, execute };
}

/** A row of system_schema.views on shop.users, with one option. */
const view = (overrides: Record<string, unknown>) => ({
  keyspace_name: 'shop',
  base_table_name: 'users',
  include_all_columns: false,
  where_clause: '',
  comment: '',
  id: types.Uuid.fromString('5a1c395e-b41f-11e5-9f22-ba0be0483c18'),
  ...overrides,
});

describe('describeKeyspace', () => {
  it('reads system_schema.keyspaces for the keyspace', async () => {
    const { client, execute } = fakeClient({
      keyspaces: [{ keyspace_name: 'shop', durable_writes: true, replication: new Map([['class', 'SimpleStrategy'], ['replication_factor', '1']]) }],
    });
    await expect(describeKeyspace(client, 'shop')).resolves.toBe(
      "CREATE KEYSPACE shop WITH replication = {'class': 'SimpleStrategy', 'replication_factor': '1'} AND durable_writes = true;",
    );
    expect(execute.mock.calls[0]![1]).toEqual(['shop']);
  });

  it('follows CREATE KEYSPACE with the types (each after those it uses), functions and aggregates', async () => {
    const { client } = fakeClient({
      keyspaces: [{ keyspace_name: 'shop', durable_writes: true, replication: { class: 'SimpleStrategy', replication_factor: '1' } }],
      types: [
        { keyspace_name: 'shop', type_name: 'customer', field_names: ['name', 'home'], field_types: ['text', 'frozen<address>'] },
        { keyspace_name: 'shop', type_name: 'address', field_names: ['street'], field_types: ['text'] },
      ],
      functions: [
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
      ],
      aggregates: [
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
      ],
    });

    const statements = splitCqlStatements(await describeKeyspace(client, 'shop'));

    expect(statements.map((s) => s.text.split('\n')[0])).toEqual([
      "CREATE KEYSPACE shop WITH replication = {'class': 'SimpleStrategy', 'replication_factor': '1'} AND durable_writes = true",
      'CREATE TYPE shop.address (',
      'CREATE TYPE shop.customer (',
      'CREATE FUNCTION shop.twice(x int)',
      'CREATE AGGREGATE shop.total(int)',
    ]);
  });

  it('answers 404 for an unknown keyspace', async () => {
    const { client } = fakeClient({});
    await expect(describeKeyspace(client, 'nope')).rejects.toMatchObject({
      message: 'Keyspace nope not found.',
      status: 404,
    });
  });
});

describe('describeTable', () => {
  it('combines the options, columns and indexes of the table', async () => {
    const { client, execute } = fakeClient({
      tables: [{ keyspace_name: 'shop', table_name: 'users', comment: 'people' }],
      columns: [
        { column_name: 'name', type: 'text', kind: 'regular', position: -1, clustering_order: 'none' },
        { column_name: 'id', type: 'uuid', kind: 'partition_key', position: 0, clustering_order: 'none' },
      ],
      indexes: [{ index_name: 'users_name', kind: 'COMPOSITES', options: new Map([['target', 'name']]) }],
    });

    await expect(describeTable(client, 'shop', 'users')).resolves.toBe(
      "CREATE TABLE shop.users (\n    id uuid PRIMARY KEY,\n    name text\n) WITH comment = 'people';\n\n" +
        'CREATE INDEX users_name ON shop.users (name);',
    );
    for (const call of execute.mock.calls) {
      // The keyspace's views are read to find those built on the table.
      expect(call[1]).toEqual(String(call[0]).includes('system_schema.views') ? ['shop'] : ['shop', 'users']);
    }
  });

  it('appends the materialized views built on the table, by name, after its indexes', async () => {
    const { client } = fakeClient({
      tables: [{ keyspace_name: 'shop', table_name: 'users' }],
      columns: [
        { table_name: 'users', column_name: 'id', type: 'uuid', kind: 'partition_key', position: 0 },
        { table_name: 'users', column_name: 'email', type: 'text', kind: 'regular', position: -1 },
        { table_name: 'users_by_email', column_name: 'email', type: 'text', kind: 'partition_key', position: 0 },
        { table_name: 'users_by_email', column_name: 'id', type: 'uuid', kind: 'clustering', position: 0, clustering_order: 'asc' },
        { table_name: 'all_users', column_name: 'id', type: 'uuid', kind: 'partition_key', position: 0 },
        { table_name: 'all_users', column_name: 'email', type: 'text', kind: 'clustering', position: 0, clustering_order: 'desc' },
      ],
      indexes: [{ table_name: 'users', index_name: 'users_email', kind: 'COMPOSITES', options: { target: 'email' } }],
      views: [
        view({ view_name: 'users_by_email', where_clause: 'email IS NOT NULL AND id IS NOT NULL' }),
        view({ view_name: 'all_users', where_clause: 'id IS NOT NULL AND email IS NOT NULL', include_all_columns: true }),
        view({ view_name: 'orders_by_day', base_table_name: 'orders' }),
      ],
    });

    const statements = (await describeTable(client, 'shop', 'users')).split('\n\n');

    expect(statements[0]).toMatch(/^CREATE TABLE shop\.users \(/);
    expect(statements[1]).toBe('CREATE INDEX users_email ON shop.users (email);');
    expect(statements.slice(2)).toEqual([
      [
        'CREATE MATERIALIZED VIEW shop.all_users AS',
        '    SELECT *',
        '    FROM shop.users',
        '    WHERE id IS NOT NULL AND email IS NOT NULL',
        '    PRIMARY KEY (id, email)',
        "    WITH CLUSTERING ORDER BY (email DESC)\n    AND comment = '';",
      ].join('\n'),
      [
        'CREATE MATERIALIZED VIEW shop.users_by_email AS',
        '    SELECT email, id',
        '    FROM shop.users',
        '    WHERE email IS NOT NULL AND id IS NOT NULL',
        '    PRIMARY KEY (email, id)',
        "    WITH CLUSTERING ORDER BY (id ASC)\n    AND comment = '';",
      ].join('\n'),
    ]);
  });

  it('describes a materialized view asked for by name', async () => {
    const { client } = fakeClient({
      columns: [
        { table_name: 'users_by_email', column_name: 'email', type: 'text', kind: 'partition_key', position: 0 },
        { table_name: 'users_by_email', column_name: 'id', type: 'uuid', kind: 'clustering', position: 0 },
      ],
      views: [view({ view_name: 'users_by_email', where_clause: 'email IS NOT NULL AND id IS NOT NULL' })],
    });

    await expect(describeTable(client, 'shop', 'users_by_email')).resolves.toMatch(
      /^CREATE MATERIALIZED VIEW shop\.users_by_email AS\n {4}SELECT email, id\n {4}FROM shop\.users\n/,
    );
  });

  it('answers 404 for a name that is neither a table nor a view, without reading its columns', async () => {
    const { client, execute } = fakeClient({});
    await expect(describeTable(client, 'shop', 'nope')).rejects.toMatchObject({
      message: 'Table shop.nope not found.',
      status: 404,
    });
    expect(execute.mock.calls.map((c) => /FROM system_schema\.(\w+)/.exec(String(c[0]))?.[1])).toEqual([
      'tables',
      'views',
    ]);
  });
});
