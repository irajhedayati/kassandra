import { describe, expect, it } from 'vitest';
import { CqlBuildError } from './create-table.js';
import { splitCqlStatements } from './cql-statements.js';
import {
  buildAlterKeyspaceCql,
  buildAlterTableCql,
  buildCreateIndexCql,
  buildDropIndexCql,
  buildDropKeyspaceCql,
  buildDropTableCql,
  buildTruncateTableCql,
  planAlterTable,
  indexTargetsFor,
  replicationCql,
  suggestIndexName,
  supportsSai,
  tableOptionClauses,
  type CreateIndexOptions,
} from './schema-changes.js';
import type { AlterTableChange, ColumnInfo, IndexInfo, TableSchema, ViewInfo } from './types/schema.js';

const col = (name: string, cql_type: string, kind: ColumnInfo['kind'] = 'regular', position = -1): ColumnInfo => ({
  name,
  cql_type,
  kind,
  position,
  clustering_order: 'ASC',
});

/** shop.orders: (customer_id, placed_at) key, a static, regular columns and a mixed-case one. */
const orders = (overrides: Partial<TableSchema> = {}): TableSchema => ({
  keyspace: 'shop',
  table_name: 'orders',
  columns: [
    col('customer_id', 'uuid', 'partition_key', 0),
    col('placed_at', 'timestamp', 'clustering', 0),
    col('region', 'text', 'static'),
    col('total', 'decimal'),
    col('My Notes', 'text'),
  ],
  indexes: [],
  views: [],
  ...overrides,
});

/** shop.users: a partition key only. */
const users = (): TableSchema => ({
  keyspace: 'shop',
  table_name: 'users',
  columns: [col('id', 'uuid', 'partition_key', 0), col('email', 'text')],
});

/** shop.page_views: a table of counters. */
const pageViews = (): TableSchema => ({
  keyspace: 'shop',
  table_name: 'page_views',
  columns: [col('page', 'text', 'partition_key', 0), col('hits', 'counter')],
});

const index = (name: string, column: string): IndexInfo => ({
  name,
  table: 'orders',
  kind: 'COMPOSITES',
  implementation: 'secondary',
  target: column,
  column,
  targetType: null,
  className: null,
  options: {},
  cql: '',
});

const view = (name: string): ViewInfo => ({
  keyspace: 'shop',
  name,
  baseTable: 'orders',
  whereClause: '',
  includeAllColumns: true,
  columns: [],
  cql: '',
});

/** The error of a single change, or its statement. */
const one = (schema: TableSchema, change: AlterTableChange): string => {
  const [step] = planAlterTable(schema, [change]);
  return 'error' in step! ? `error: ${step.error}` : step!.cql;
};

describe('ALTER TABLE ADD', () => {
  it('adds a regular column, with the type normalised and the name quoted as given', () => {
    expect(one(orders(), { kind: 'add_column', name: 'Coupon', type: 'MAP<Text,  int>' })).toBe(
      'ALTER TABLE "shop"."orders" ADD "Coupon" map<text, int>',
    );
  });

  it('adds a static column to a table with clustering columns', () => {
    expect(one(orders(), { kind: 'add_column', name: 'tier', type: 'text', static: true })).toBe(
      'ALTER TABLE "shop"."orders" ADD "tier" text STATIC',
    );
  });

  it('refuses a static column without clustering columns', () => {
    expect(one(users(), { kind: 'add_column', name: 'tier', type: 'text', static: true })).toBe(
      'error: Static column "tier" needs a table with clustering columns',
    );
  });

  it("refuses a column that exists: its type can't be changed", () => {
    expect(one(orders(), { kind: 'add_column', name: 'total', type: 'double' })).toBe(
      "error: Column \"total\" already exists (decimal): Cassandra can't change a column's type",
    );
  });

  it('refuses an invalid name or type', () => {
    expect(one(orders(), { kind: 'add_column', name: '1st', type: 'int' })).toMatch(/^error: Column name "1st" must start/);
    expect(one(orders(), { kind: 'add_column', name: 'x', type: 'string' })).toBe('error: Unknown CQL type "string"');
  });

  it('keeps counters and other columns apart', () => {
    expect(one(pageViews(), { kind: 'add_column', name: 'likes', type: 'counter' })).toBe(
      'ALTER TABLE "shop"."page_views" ADD "likes" counter',
    );
    expect(one(pageViews(), { kind: 'add_column', name: 'title', type: 'text' })).toBe(
      'error: A table of counters can only get more counter columns, not text',
    );
    expect(one(users(), { kind: 'add_column', name: 'hits', type: 'counter' })).toBe(
      'error: Counter column "hits" can only be added to a table of counters',
    );
    expect(one(orders(), { kind: 'add_column', name: 'hits', type: 'counter', static: true })).toBe(
      'error: Counter columns cannot be static',
    );
  });
});

describe('ALTER TABLE DROP', () => {
  it('drops a regular or static column, quoted as given', () => {
    expect(one(orders(), { kind: 'drop_column', name: 'My Notes' })).toBe('ALTER TABLE "shop"."orders" DROP "My Notes"');
    expect(one(orders(), { kind: 'drop_column', name: 'region' })).toBe('ALTER TABLE "shop"."orders" DROP "region"');
  });

  it("refuses a key column: it can't be dropped", () => {
    expect(one(orders(), { kind: 'drop_column', name: 'placed_at' })).toBe(
      "error: Key column \"placed_at\" can't be dropped: it is part of the primary key",
    );
    expect(one(orders(), { kind: 'drop_column', name: 'customer_id' })).toMatch(/^error: Key column "customer_id"/);
  });

  it('refuses a column that does not exist (names are case-sensitive)', () => {
    expect(one(orders(), { kind: 'drop_column', name: 'my notes' })).toBe('error: Column "my notes" doesn\'t exist');
  });

  it('refuses an indexed column, and any column of a table with views', () => {
    expect(one(orders({ indexes: [index('orders_total', 'total')] }), { kind: 'drop_column', name: 'total' })).toBe(
      'error: Column "total" is indexed (orders_total): drop the index first',
    );
    expect(one(orders({ views: [view('orders_by_total')] }), { kind: 'drop_column', name: 'total' })).toBe(
      "error: Columns can't be dropped from a table with materialized views (orders_by_total)",
    );
  });
});

describe('ALTER TABLE RENAME', () => {
  it('renames a partition or clustering column', () => {
    expect(one(orders(), { kind: 'rename_column', from: 'placed_at', to: 'ordered_at' })).toBe(
      'ALTER TABLE "shop"."orders" RENAME "placed_at" TO "ordered_at"',
    );
    expect(one(users(), { kind: 'rename_column', from: 'id', to: 'user_id' })).toBe(
      'ALTER TABLE "shop"."users" RENAME "id" TO "user_id"',
    );
  });

  it('refuses a column that is not part of the primary key: only key columns can be renamed', () => {
    expect(one(orders(), { kind: 'rename_column', from: 'total', to: 'amount' })).toBe(
      'error: Only primary key columns can be renamed; "total" is a regular column',
    );
    expect(one(orders(), { kind: 'rename_column', from: 'region', to: 'area' })).toBe(
      'error: Only primary key columns can be renamed; "region" is a static column',
    );
  });

  it('refuses a missing column, an invalid, taken or unchanged name, and an indexed column', () => {
    expect(one(orders(), { kind: 'rename_column', from: 'nope', to: 'x' })).toBe('error: Column "nope" doesn\'t exist');
    expect(one(orders(), { kind: 'rename_column', from: 'placed_at', to: 'placed at' })).toMatch(/^error: New name "placed at" must start/);
    expect(one(orders(), { kind: 'rename_column', from: 'placed_at', to: 'total' })).toBe('error: Column "total" already exists');
    expect(one(orders(), { kind: 'rename_column', from: 'placed_at', to: 'placed_at' })).toBe(
      'error: Column "placed_at" already has that name',
    );
    expect(
      one(orders({ indexes: [index('orders_placed', 'placed_at')] }), { kind: 'rename_column', from: 'placed_at', to: 'at' }),
    ).toBe('error: Column "placed_at" is indexed (orders_placed): drop the index first');
  });
});

describe('ALTER TABLE WITH', () => {
  it('changes the options given, in a fixed order', () => {
    expect(
      one(orders(), {
        kind: 'options',
        options: {
          caching: { keys: 'ALL', rowsPerPartition: 100 },
          compression: 'none',
          compaction: 'LeveledCompactionStrategy',
          gcGraceSeconds: 3600,
          defaultTimeToLive: 0,
          comment: "Customer's orders",
        },
      }),
    ).toBe(
      'ALTER TABLE "shop"."orders" WITH comment = \'Customer\'\'s orders\' AND default_time_to_live = 0 AND gc_grace_seconds = 3600' +
        " AND compaction = {'class': 'LeveledCompactionStrategy'} AND compression = {'enabled': false}" +
        " AND caching = {'keys': 'ALL', 'rows_per_partition': '100'}",
    );
  });

  it("clears the comment with ''", () => {
    expect(tableOptionClauses({ comment: '' })).toEqual(["comment = ''"]);
  });

  it('refuses no options, and invalid values', () => {
    const error = (options: Parameters<typeof tableOptionClauses>[0]) => () => tableOptionClauses(options);
    expect(error({})).toThrow('Choose at least one option to change');
    expect(error({ defaultTimeToLive: -1 })).toThrow('Default TTL must be a whole number of 0 or more');
    expect(error({ gcGraceSeconds: 1.5 })).toThrow('GC grace seconds must be a whole number of 0 or more');
    expect(error({ compaction: 'Fast' as never })).toThrow('Unknown compaction strategy');
    expect(error({ compression: 'zip' as never })).toThrow('Unknown compression algorithm');
    expect(error({ caching: { keys: 'SOME' as never, rowsPerPartition: 'ALL' } })).toThrow('Key caching must be ALL or NONE');
    expect(error({ caching: { keys: 'NONE', rowsPerPartition: 0 } })).toThrow(
      'Rows per partition must be ALL, NONE or a whole number of at least 1',
    );
  });
});

describe('planAlterTable', () => {
  it('checks each change against the schema the earlier ones leave', () => {
    const steps = planAlterTable(orders(), [
      { kind: 'add_column', name: 'coupon', type: 'text' },
      { kind: 'drop_column', name: 'coupon' },
      { kind: 'drop_column', name: 'coupon' },
      { kind: 'rename_column', from: 'placed_at', to: 'ordered_at' },
      { kind: 'rename_column', from: 'placed_at', to: 'at' },
    ]);
    expect(steps.map((s) => ('error' in s ? `error: ${s.error}` : s.cql))).toEqual([
      'ALTER TABLE "shop"."orders" ADD "coupon" text',
      'ALTER TABLE "shop"."orders" DROP "coupon"',
      'error: Column "coupon" doesn\'t exist',
      'ALTER TABLE "shop"."orders" RENAME "placed_at" TO "ordered_at"',
      'error: Column "placed_at" doesn\'t exist',
    ]);
    expect(steps[2]!.change).toEqual({ kind: 'drop_column', name: 'coupon' });
  });

  it('does not apply an invalid change for the ones after it', () => {
    const steps = planAlterTable(orders(), [
      { kind: 'add_column', name: 'total', type: 'int' },
      { kind: 'drop_column', name: 'total' },
    ]);
    expect(steps.map((s) => 'error' in s)).toEqual([true, false]);
  });

  it('refuses every change of a materialized view', () => {
    const v: TableSchema = { ...orders(), table_name: 'orders_by_total', view: { ...view('orders_by_total') } };
    expect(one(v, { kind: 'options', options: { comment: 'x' } })).toBe(
      'error: orders_by_total is a materialized view: change its base table orders instead',
    );
  });
});

describe('buildAlterTableCql', () => {
  it('returns one statement per change, each a single statement for the splitter', () => {
    const statements = buildAlterTableCql(orders(), [
      { kind: 'add_column', name: 'coupon', type: 'text' },
      { kind: 'options', options: { comment: 'a; b' } },
    ]);
    expect(statements).toEqual([
      'ALTER TABLE "shop"."orders" ADD "coupon" text',
      'ALTER TABLE "shop"."orders" WITH comment = \'a; b\'',
    ]);
    for (const s of statements) expect(splitCqlStatements(s)).toHaveLength(1);
  });

  it('throws the first error, saying which change it is when there are several', () => {
    expect(() => buildAlterTableCql(orders(), [])).toThrow('Add at least one change');
    expect(() => buildAlterTableCql(orders(), [{ kind: 'drop_column', name: 'placed_at' }])).toThrow(
      /^Key column "placed_at" can't be dropped/,
    );
    expect(() =>
      buildAlterTableCql(orders(), [
        { kind: 'add_column', name: 'coupon', type: 'text' },
        { kind: 'drop_column', name: 'placed_at' },
      ]),
    ).toThrow(/^Change 2: Key column "placed_at"/);
    expect(() => buildAlterTableCql(orders(), [{ kind: 'drop_column', name: 'nope' }])).toThrow(CqlBuildError);
  });
});

describe('ALTER KEYSPACE', () => {
  it('changes the replication, with each strategy', () => {
    expect(
      buildAlterKeyspaceCql('shop', { replication: { strategy: 'SimpleStrategy', replicationFactor: 3 } }),
    ).toBe(`ALTER KEYSPACE "shop" WITH REPLICATION = {'class': 'SimpleStrategy', 'replication_factor': 3}`);
    expect(
      buildAlterKeyspaceCql('My Shop', {
        replication: { strategy: 'NetworkTopologyStrategy', datacenters: { dc1: 3, "d'c2": 2 } },
        durableWrites: false,
      }),
    ).toBe(
      `ALTER KEYSPACE "My Shop" WITH REPLICATION = {'class': 'NetworkTopologyStrategy', 'dc1': 3, 'd''c2': 2} AND DURABLE_WRITES = false`,
    );
  });

  it('changes durable writes alone', () => {
    expect(buildAlterKeyspaceCql('shop', { durableWrites: true })).toBe('ALTER KEYSPACE "shop" WITH DURABLE_WRITES = true');
  });

  it('refuses no change, a missing keyspace, and invalid replication', () => {
    expect(() => buildAlterKeyspaceCql('shop', {})).toThrow('Change the replication or durable writes');
    expect(() => buildAlterKeyspaceCql('', { durableWrites: true })).toThrow('Select a keyspace');
    expect(() => replicationCql({ strategy: 'SimpleStrategy', replicationFactor: 0 })).toThrow(
      'Replication factor must be a whole number of at least 1',
    );
    expect(() => replicationCql({ strategy: 'NetworkTopologyStrategy', datacenters: {} })).toThrow(
      'Add at least one datacenter',
    );
    expect(() => replicationCql({ strategy: 'NetworkTopologyStrategy', datacenters: { ' ': 1 } })).toThrow(
      'Datacenter name is required',
    );
    expect(() => replicationCql({ strategy: 'NetworkTopologyStrategy', datacenters: { dc1: 1.5 } })).toThrow(
      'Replicas for "dc1" must be a whole number of at least 1',
    );
    expect(() => replicationCql({ strategy: 'LocalStrategy' as never })).toThrow('Unknown replication strategy');
  });
});

describe('TRUNCATE', () => {
  it('truncates a table, quoted as given', () => {
    expect(buildTruncateTableCql('shop', 'My Orders')).toBe('TRUNCATE TABLE "shop"."My Orders"');
  });

  it('refuses a materialized view, pointing to its base table', () => {
    const v: TableSchema = { ...orders(), table_name: 'orders_by_total', view: view('orders_by_total') };
    expect(() => buildTruncateTableCql('shop', 'orders_by_total', v)).toThrow(
      'orders_by_total is a materialized view: truncate its base table orders instead, which empties the view too',
    );
  });
});

describe('DROP TABLE', () => {
  it('drops a table, with or without IF EXISTS', () => {
    expect(buildDropTableCql('shop', 'orders')).toBe('DROP TABLE "shop"."orders"');
    expect(buildDropTableCql('shop', 'orders', { ifExists: true }, orders())).toBe('DROP TABLE IF EXISTS "shop"."orders"');
  });

  it('refuses a table with views, and a view', () => {
    expect(() => buildDropTableCql('shop', 'orders', {}, orders({ views: [view('a'), view('b')] }))).toThrow(
      'orders has materialized views (a, b): drop them before the table',
    );
    const v: TableSchema = { ...orders(), table_name: 'a', view: view('a') };
    expect(() => buildDropTableCql('shop', 'a', {}, v)).toThrow("a is a materialized view, not a table: DROP TABLE can't remove it");
  });

  it('refuses a missing name', () => {
    expect(() => buildDropTableCql('shop', ' ')).toThrow('Select a table');
  });
});

describe('DROP KEYSPACE', () => {
  it('drops a keyspace, with or without IF EXISTS', () => {
    expect(buildDropKeyspaceCql('shop')).toBe('DROP KEYSPACE "shop"');
    expect(buildDropKeyspaceCql('My Shop', { ifExists: true })).toBe('DROP KEYSPACE IF EXISTS "My Shop"');
    expect(() => buildDropKeyspaceCql('')).toThrow('Select a keyspace');
  });
});

describe('CREATE INDEX', () => {
  const shop = (overrides: Partial<TableSchema> = {}): TableSchema => ({
    keyspace: 'shop',
    table_name: 'orders',
    columns: [
      col('customer_id', 'uuid', 'partition_key', 0),
      col('placed_at', 'timestamp', 'clustering', 0),
      col('status', 'text'),
      col('Notes', 'text'),
      col('tags', 'set<text>'),
      col('lines', 'list<int>'),
      col('attrs', 'map<text, text>'),
      col('frozen_attrs', 'frozen<map<text, int>>'),
      col('frozen_tags', 'frozen<set<text>>'),
      col('hits', 'counter'),
    ],
    indexes: [],
    views: [],
    ...overrides,
  });
  const sai = { saiSupported: true };
  const build = (req: Partial<Parameters<typeof buildCreateIndexCql>[1]>, schema = shop(), options: CreateIndexOptions = sai) =>
    buildCreateIndexCql(schema, { column: 'status', kind: 'secondary', ...req }, options);

  it('creates a secondary index on a column, with a name and IF NOT EXISTS', () => {
    expect(build({})).toBe('CREATE INDEX ON "shop"."orders" ("status")');
    expect(build({ column: 'Notes', name: 'orders_notes_idx', ifNotExists: true })).toBe(
      'CREATE INDEX IF NOT EXISTS "orders_notes_idx" ON "shop"."orders" ("Notes")',
    );
  });

  it('creates an SAI index with USING StorageAttachedIndex', () => {
    expect(build({ kind: 'sai', name: 'orders_status_idx' })).toBe(
      `CREATE CUSTOM INDEX "orders_status_idx" ON "shop"."orders" ("status") USING 'StorageAttachedIndex'`,
    );
  });

  it.each([
    ['tags', 'values', 'VALUES("tags")'],
    ['lines', 'values', 'VALUES("lines")'],
    ['attrs', 'keys', 'KEYS("attrs")'],
    ['attrs', 'values', 'VALUES("attrs")'],
    ['attrs', 'entries', 'ENTRIES("attrs")'],
    ['frozen_attrs', 'full', 'FULL("frozen_attrs")'],
    ['frozen_tags', 'full', 'FULL("frozen_tags")'],
  ] as const)('indexes %s on %s', (column, target, on) => {
    expect(build({ column, target })).toBe(`CREATE INDEX ON "shop"."orders" (${on})`);
    expect(build({ column, target, kind: 'sai' })).toBe(
      `CREATE CUSTOM INDEX ON "shop"."orders" (${on}) USING 'StorageAttachedIndex'`,
    );
  });

  it('defaults the target from the column type', () => {
    expect(indexTargetsFor('text')).toEqual(['column']);
    expect(indexTargetsFor('map<text, int>')).toEqual(['values', 'keys', 'entries']);
    expect(indexTargetsFor('set<text>')).toEqual(['values']);
    expect(indexTargetsFor('frozen<list<int>>')).toEqual(['full']);
    expect(build({ column: 'attrs' })).toBe('CREATE INDEX ON "shop"."orders" (VALUES("attrs"))');
    expect(build({ column: 'frozen_tags' })).toBe('CREATE INDEX ON "shop"."orders" (FULL("frozen_tags"))');
  });

  it('refuses SAI on a cluster that does not support it, saying what it runs', () => {
    expect(() => build({ kind: 'sai' }, shop(), { saiSupported: false, version: '4.1.3' })).toThrow(
      'SAI indexes need Cassandra 5.0 or later (or DSE 6.8 or later); this cluster runs 4.1.3. Create a secondary index instead.',
    );
    // A secondary index is fine there.
    expect(build({}, shop(), { saiSupported: false })).toBe('CREATE INDEX ON "shop"."orders" ("status")');
  });

  it('refuses a target the column type does not allow', () => {
    expect(() => build({ column: 'status', target: 'keys' })).toThrow(
      "A text column can't be indexed on KEYS(); use the column",
    );
    expect(() => build({ column: 'tags', target: 'keys' })).toThrow("A set<text> column can't be indexed on KEYS(); use VALUES()");
    expect(() => build({ column: 'attrs', target: 'full' })).toThrow(/can't be indexed on FULL\(\); use VALUES\(\), KEYS\(\), ENTRIES\(\)/);
    expect(() => build({ column: 'frozen_attrs', target: 'column' })).toThrow(/can't be indexed on the column itself; use FULL\(\)/);
  });

  it('refuses counters, the only partition key column, unknown columns and views', () => {
    expect(() => build({ column: 'hits' })).toThrow("Counter columns can't be indexed");
    expect(() =>
      build({ column: 'id' }, shop({ columns: [col('id', 'uuid', 'partition_key', 0), col('v', 'text')] })),
    ).toThrow(`"id" is the only partition key column: queries on it don't need an index`);
    // A part of a composite partition key can be.
    expect(
      build({ column: 'a' }, shop({ columns: [col('a', 'int', 'partition_key', 0), col('b', 'int', 'partition_key', 1)] })),
    ).toBe('CREATE INDEX ON "shop"."orders" ("a")');
    expect(() => build({ column: 'nope' })).toThrow('Column "nope" doesn\'t exist');
    expect(() => build({ column: '' })).toThrow('Choose a column');
    expect(() => build({}, shop({ view: { ...view('orders_by_x'), baseTable: 'orders' } }))).toThrow(
      'orders is a materialized view: index its base table orders instead',
    );
  });

  it('refuses a target that is indexed already, and a taken or invalid name, unless IF NOT EXISTS', () => {
    const indexed = shop({ indexes: [{ ...index('orders_status', 'status') }, { ...index('orders_attrs_keys', 'attrs'), targetType: 'keys' }] });
    expect(() => build({}, indexed)).toThrow('"status" is already indexed by orders_status');
    expect(() => build({ column: 'attrs', target: 'keys' }, indexed)).toThrow('KEYS("attrs") is already indexed by orders_attrs_keys');
    expect(build({ column: 'attrs', target: 'values' }, indexed)).toBe('CREATE INDEX ON "shop"."orders" (VALUES("attrs"))');
    expect(() => build({ column: 'Notes', name: 'orders_status' }, indexed)).toThrow('An index called orders_status already exists');
    expect(build({ ifNotExists: true, name: 'orders_status' }, indexed)).toBe(
      'CREATE INDEX IF NOT EXISTS "orders_status" ON "shop"."orders" ("status")',
    );
    expect(() => build({ name: '1st' })).toThrow(/^Index name "1st" must start with a letter/);
  });

  it('suggests the name Cassandra would give', () => {
    expect(suggestIndexName('orders', 'status')).toBe('orders_status_idx');
    expect(suggestIndexName('orders', 'My Notes')).toBe('orders_My_Notes_idx');
  });
});

describe('DROP INDEX', () => {
  it('drops an index of the keyspace, with or without IF EXISTS', () => {
    expect(buildDropIndexCql('shop', 'orders_status')).toBe('DROP INDEX "shop"."orders_status"');
    expect(buildDropIndexCql('shop', 'orders_status', { ifExists: true })).toBe('DROP INDEX IF EXISTS "shop"."orders_status"');
    expect(() => buildDropIndexCql('shop', ' ')).toThrow('Select an index');
  });
});

describe('supportsSai', () => {
  it.each([
    ['5.0.0', null, true],
    ['5.0.2', null, true],
    ['5.1-SNAPSHOT', null, true],
    ['4.1.3', null, false],
    ['3.11.17', null, false],
    ['4.0.0.6816', '6.8.40', true],
    ['4.0.0.6900', '6.9.0', true],
    ['4.0.0.684', '6.7.15', false],
    [null, null, false],
  ])('release %s, DSE %s: %s', (releaseVersion, dseVersion, expected) => {
    expect(supportsSai({ releaseVersion, dseVersion })).toBe(expected);
  });
});
