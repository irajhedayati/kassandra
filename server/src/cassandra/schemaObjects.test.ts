import { describe, expect, it, vi } from 'vitest';
import type { Client as CassandraClient } from 'cassandra-driver';
import { splitCqlStatements, type ColumnInfo, type UserTypeInfo } from '@kassandra/shared';
import {
  getKeyspaceObjects,
  getTableIndexes,
  getViews,
  renderCreateView,
  sortTypesByDependency,
  typeUsage,
  toAggregateInfo,
  toFunctionInfo,
  toIndexInfo,
  toTableOptions,
  toUserTypeInfo,
  toViewInfo,
  type AggregateRow,
  type FunctionRow,
  type IndexRow,
  type TypeRow,
  type ViewRow,
} from './schemaObjects.js';

const col = (
  name: string,
  cql_type: string,
  kind: ColumnInfo['kind'] = 'regular',
  position = -1,
  clustering_order: ColumnInfo['clustering_order'] = 'ASC',
): ColumnInfo => ({ name, cql_type, kind, position, clustering_order });

describe('indexes', () => {
  const info = (row: IndexRow) => toIndexInfo('shop', 'orders', row);

  it('reads a legacy secondary index on a plain column', () => {
    expect(info({ index_name: 'orders_status', kind: 'COMPOSITES', options: new Map([['target', 'status']]) })).toEqual({
      name: 'orders_status',
      table: 'orders',
      kind: 'COMPOSITES',
      implementation: 'secondary',
      target: 'status',
      column: 'status',
      targetType: null,
      className: null,
      options: {},
      cql: 'CREATE INDEX orders_status ON shop.orders (status);',
    });
  });

  it('tells which part of a collection is indexed, and unquotes the column', () => {
    const target = (t: string) => info({ index_name: 'i', kind: 'COMPOSITES', options: { target: t } });
    expect([target('keys(scores)'), target('values(tags)'), target('entries(scores)'), target('full(billing)')].map(
      (i) => [i.targetType, i.column],
    )).toEqual([
      ['keys', 'scores'],
      ['values', 'tags'],
      ['entries', 'scores'],
      ['full', 'billing'],
    ]);
    expect(target('"Notes"')).toMatchObject({ column: 'Notes', targetType: null });
    expect(target('values("My ""Tags""")')).toMatchObject({ column: 'My "Tags"', targetType: 'values' });
  });

  it('recognises SAI (by class or alias) and SASI, and keeps the other options', () => {
    const sai = info({
      index_name: 'orders_total',
      kind: 'CUSTOM',
      options: new Map([
        ['class_name', 'org.apache.cassandra.index.sai.StorageAttachedIndex'],
        ['target', 'total'],
        ['case_sensitive', 'false'],
      ]),
    });
    expect(sai).toMatchObject({
      kind: 'CUSTOM',
      implementation: 'sai',
      className: 'org.apache.cassandra.index.sai.StorageAttachedIndex',
      options: { case_sensitive: 'false' },
      cql: "CREATE CUSTOM INDEX orders_total ON shop.orders (total) USING 'org.apache.cassandra.index.sai.StorageAttachedIndex' WITH OPTIONS = {'case_sensitive': 'false'};",
    });
    const custom = (className: string) =>
      info({ index_name: 'i', kind: 'CUSTOM', options: { class_name: className, target: 'v' } }).implementation;
    expect(custom('sai')).toBe('sai');
    expect(custom('StorageAttachedIndex')).toBe('sai');
    expect(custom('org.apache.cassandra.index.sasi.SASIIndex')).toBe('sasi');
    expect(custom('com.example.LuceneIndex')).toBe('custom');
  });
});

describe('materialized views', () => {
  const row = (overrides: Partial<ViewRow> = {}): ViewRow => ({
    keyspace_name: 'shop',
    view_name: 'orders_by_status',
    base_table_name: 'orders',
    base_table_id: 'ignored',
    id: 'ignored',
    include_all_columns: false,
    where_clause: 'status IS NOT NULL AND customer_id IS NOT NULL AND region IS NOT NULL AND order_id IS NOT NULL',
    bloom_filter_fp_chance: 0.01,
    caching: new Map([
      ['keys', 'ALL'],
      ['rows_per_partition', 'NONE'],
    ]),
    comment: '',
    crc_check_chance: 1,
    gc_grace_seconds: 864000,
    ...overrides,
  });
  const columns = [
    col('status', 'text', 'partition_key', 0),
    col('region', 'text', 'partition_key', 1),
    col('customer_id', 'uuid', 'clustering', 0, 'DESC'),
    col('order_id', 'timeuuid', 'clustering', 1),
    col('total', 'decimal'),
    col('Notes', 'text'),
  ];

  it('renders the selected columns, base table, WHERE clause, key, clustering order and options', () => {
    expect(renderCreateView(row(), columns)).toBe(
      [
        'CREATE MATERIALIZED VIEW shop.orders_by_status AS',
        '    SELECT status, region, customer_id, order_id, "Notes", total',
        '    FROM shop.orders',
        '    WHERE status IS NOT NULL AND customer_id IS NOT NULL AND region IS NOT NULL AND order_id IS NOT NULL',
        '    PRIMARY KEY ((status, region), customer_id, order_id)',
        '    WITH CLUSTERING ORDER BY (customer_id DESC, order_id ASC)',
        '    AND bloom_filter_fp_chance = 0.01',
        "    AND caching = {'keys': 'ALL', 'rows_per_partition': 'NONE'}",
        "    AND comment = ''",
        '    AND crc_check_chance = 1.0',
        '    AND gc_grace_seconds = 864000;',
      ].join('\n'),
    );
  });

  it('selects * for a view of every column, and quotes names that need it', () => {
    const cql = renderCreateView(
      row({ keyspace_name: 'Shop', view_name: 'By Status', base_table_name: 'Orders', include_all_columns: true }),
      [col('status', 'text', 'partition_key', 0), col('id', 'uuid', 'clustering', 0)],
    );
    expect(cql.split('\n').slice(0, 5)).toEqual([
      'CREATE MATERIALIZED VIEW "Shop"."By Status" AS',
      '    SELECT *',
      '    FROM "Shop"."Orders"',
      expect.stringMatching(/^ {4}WHERE /),
      '    PRIMARY KEY (status, id)',
    ]);
    expect(splitCqlStatements(cql)).toHaveLength(1);
  });

  it('becomes a ViewInfo with its columns', () => {
    expect(toViewInfo(row(), columns)).toMatchObject({
      keyspace: 'shop',
      name: 'orders_by_status',
      baseTable: 'orders',
      whereClause: expect.stringMatching(/^status IS NOT NULL/),
      includeAllColumns: false,
      columns,
      cql: expect.stringMatching(/^CREATE MATERIALIZED VIEW shop\.orders_by_status AS\n/),
    });
  });
});

describe('user-defined types', () => {
  const type = (type_name: string, fields: [string, string][]): TypeRow => ({
    keyspace_name: 'shop',
    type_name,
    field_names: fields.map(([n]) => n),
    field_types: fields.map(([, t]) => t),
  });

  it('reads the fields in order and renders CREATE TYPE', () => {
    expect(toUserTypeInfo(type('address', [['street', 'text'], ['zip', 'int'], ['Unit', 'text']]))).toEqual({
      keyspace: 'shop',
      name: 'address',
      fields: [
        { name: 'street', type: 'text' },
        { name: 'zip', type: 'int' },
        { name: 'Unit', type: 'text' },
      ],
      usedBy: [],
      cql: 'CREATE TYPE shop.address (\n    street text,\n    zip int,\n    "Unit" text\n);',
    });
  });

  it('keeps UDTs nested in other UDTs as their CQL type', () => {
    expect(
      toUserTypeInfo(type('customer', [['home', 'frozen<address>'], ['wallets', 'map<text, frozen<"Money">>']])).fields,
    ).toEqual([
      { name: 'home', type: 'frozen<address>' },
      { name: 'wallets', type: 'map<text, frozen<"Money">>' },
    ]);
  });

  it('orders types after the ones they use, through every level of nesting, otherwise by name', () => {
    const types: UserTypeInfo[] = [
      type('order_line', [['item', 'frozen<item>'], ['price', 'frozen<"Money">']]),
      type('customer', [['home', 'frozen<address>'], ['orders', 'list<frozen<order_line>>']]),
      type('item', [['sku', 'text'], ['text', 'text']]),
      type('address', [['street', 'text']]),
      type('Money', [['amount', 'decimal'], ['currency', 'text']]),
      type('zone', [['name', 'text']]),
    ].map(toUserTypeInfo);

    expect(sortTypesByDependency(types).map((t) => t.name)).toEqual([
      'Money',
      'address',
      'item',
      'order_line',
      'customer',
      'zone',
    ]);
  });

  it('ignores a type that names itself or a type in no row', () => {
    const types = [type('node', [['next', 'frozen<node>'], ['other', 'frozen<missing>']])].map(toUserTypeInfo);
    expect(sortTypesByDependency(types).map((t) => t.name)).toEqual(['node']);
  });
});

describe('functions', () => {
  const fn = (overrides: Partial<FunctionRow> = {}): FunctionRow => ({
    keyspace_name: 'shop',
    function_name: 'avg_state',
    argument_names: ['state', 'val'],
    argument_types: ['frozen<tuple<int, bigint>>', 'int'],
    return_type: 'frozen<tuple<int, bigint>>',
    language: 'java',
    body: 'if (val != null) { state.setInt(0, state.getInt(0) + 1); } return state;',
    called_on_null_input: true,
    ...overrides,
  });

  it('reads the signature, arguments, return type, language, body and null handling', () => {
    expect(toFunctionInfo(fn())).toEqual({
      keyspace: 'shop',
      name: 'avg_state',
      signature: 'avg_state(frozen<tuple<int, bigint>>, int)',
      arguments: [
        { name: 'state', type: 'frozen<tuple<int, bigint>>' },
        { name: 'val', type: 'int' },
      ],
      returnType: 'frozen<tuple<int, bigint>>',
      language: 'java',
      body: 'if (val != null) { state.setInt(0, state.getInt(0) + 1); } return state;',
      calledOnNullInput: true,
      cql: [
        'CREATE FUNCTION shop.avg_state(state frozen<tuple<int, bigint>>, val int)',
        '    CALLED ON NULL INPUT',
        '    RETURNS frozen<tuple<int, bigint>>',
        '    LANGUAGE java',
        '    AS $$if (val != null) { state.setInt(0, state.getInt(0) + 1); } return state;$$;',
      ].join('\n'),
    });
  });

  it('writes RETURNS NULL ON NULL INPUT, quotes names, and a body containing $$ as a string', () => {
    const { cql } = toFunctionInfo(
      fn({
        function_name: 'Fmt',
        argument_names: ['from'],
        argument_types: ['text'],
        return_type: 'text',
        language: 'javascript',
        body: "'$$' + from + 'it''s'",
        called_on_null_input: false,
      }),
    );
    expect(cql).toBe(
      [
        'CREATE FUNCTION shop."Fmt"("from" text)',
        '    RETURNS NULL ON NULL INPUT',
        '    RETURNS text',
        '    LANGUAGE javascript',
        "    AS '''$$'' + from + ''it''''s''';",
      ].join('\n'),
    );
    expect(splitCqlStatements(cql)).toHaveLength(1);
  });

  it('renders a function without arguments', () => {
    const info = toFunctionInfo(fn({ function_name: 'now_ms', argument_names: [], argument_types: [], return_type: 'bigint' }));
    expect(info.signature).toBe('now_ms()');
    expect(info.cql.split('\n')[0]).toBe('CREATE FUNCTION shop.now_ms()');
  });
});

describe('aggregates', () => {
  const agg = (overrides: Partial<AggregateRow> = {}): AggregateRow => ({
    keyspace_name: 'shop',
    aggregate_name: 'average',
    argument_types: ['int'],
    return_type: 'double',
    state_func: 'avg_state',
    state_type: 'frozen<tuple<int, bigint>>',
    final_func: 'avg_final',
    initcond: '(0, 0)',
    ...overrides,
  });

  it('reads the state and final functions, state type and initial condition', () => {
    expect(toAggregateInfo(agg())).toEqual({
      keyspace: 'shop',
      name: 'average',
      signature: 'average(int)',
      argumentTypes: ['int'],
      returnType: 'double',
      stateFunction: 'avg_state',
      stateType: 'frozen<tuple<int, bigint>>',
      finalFunction: 'avg_final',
      initialCondition: '(0, 0)',
      cql: [
        'CREATE AGGREGATE shop.average(int)',
        '    SFUNC avg_state',
        '    STYPE frozen<tuple<int, bigint>>',
        '    FINALFUNC avg_final',
        '    INITCOND (0, 0);',
      ].join('\n'),
    });
  });

  it('leaves out FINALFUNC and INITCOND when there are none', () => {
    const info = toAggregateInfo(agg({ aggregate_name: 'Sum', state_func: 'Plus', final_func: null, initcond: null }));
    expect(info).toMatchObject({ finalFunction: null, initialCondition: null });
    expect(info.cql).toBe('CREATE AGGREGATE shop."Sum"(int)\n    SFUNC "Plus"\n    STYPE frozen<tuple<int, bigint>>;');
  });
});

/** A client whose execute() answers by the system_schema table queried; named rows only match their name. */
function fakeClient(rows: Partial<Record<string, unknown[]>>) {
  const execute = vi.fn(async (query: string, params: unknown[] = []) => {
    const table = /FROM system_schema\.(\w+)/.exec(query)?.[1] ?? '';
    const name = /(?:table_name|view_name) = \?/.test(query) ? params[1] : undefined;
    return {
      rows: (rows[table] ?? []).filter((r) => {
        const row = r as { table_name?: string; view_name?: string };
        return name === undefined || (row.table_name ?? row.view_name ?? name) === name;
      }),
    };
  });
  return { client: { execute } as unknown as CassandraClient, execute };
}

describe('typeUsage', () => {
  const types = [
    { keyspace_name: 'shop', type_name: 'address', field_names: ['street'], field_types: ['text'] },
    { keyspace_name: 'shop', type_name: 'customer', field_names: ['home'], field_types: ['frozen<address>'] },
    { keyspace_name: 'shop', type_name: 'Money', field_names: ['amount'], field_types: ['decimal'] },
    { keyspace_name: 'shop', type_name: 'unused', field_names: ['x'], field_types: ['int'] },
  ].map(toUserTypeInfo);

  it('lists the tables using each type, directly or through another type, once each and by name', () => {
    const usage = typeUsage(types, [
      { table: 'orders', type: 'frozen<customer>' },
      { table: 'orders', type: 'map<text, frozen<"Money">>' },
      { table: 'invoices', type: 'list<frozen<"Money">>' },
      { table: 'invoices', type: 'frozen<"Money">' },
      { table: 'shops', type: 'frozen<address>' },
      { table: 'users', type: 'text' },
    ]);

    expect(Object.fromEntries(usage)).toEqual({
      address: ['orders', 'shops'],
      customer: ['orders'],
      Money: ['invoices', 'orders'],
      unused: [],
    });
  });
});

describe('getKeyspaceObjects', () => {
  const keyspaces = [
    {
      keyspace_name: 'shop',
      durable_writes: true,
      replication: new Map([
        ['class', 'org.apache.cassandra.locator.NetworkTopologyStrategy'],
        ['dc1', '3'],
      ]),
    },
  ];

  it('returns the replication settings and empty lists for a keyspace without any of these objects', async () => {
    const { client, execute } = fakeClient({ keyspaces });
    await expect(getKeyspaceObjects(client, 'shop')).resolves.toEqual({
      // A plain object, so it survives JSON (a Map would become {}).
      replication: { class: 'org.apache.cassandra.locator.NetworkTopologyStrategy', dc1: '3' },
      durableWrites: true,
      views: [],
      types: [],
      functions: [],
      aggregates: [],
    });
    for (const call of execute.mock.calls) expect(call[1]).toEqual(['shop']);
  });

  it('returns null for an unknown keyspace, reading nothing else', async () => {
    const { client, execute } = fakeClient({});
    await expect(getKeyspaceObjects(client, 'nope')).resolves.toBeNull();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('marks the tables using each type, leaving out views', async () => {
    const { client } = fakeClient({
      keyspaces,
      tables: [{ table_name: 'orders' }],
      views: [{ keyspace_name: 'shop', view_name: 'orders_by_home', base_table_name: 'orders', include_all_columns: true, where_clause: '' }],
      columns: [
        { table_name: 'orders', column_name: 'home', type: 'frozen<address>', kind: 'regular', position: -1 },
        { table_name: 'orders_by_home', column_name: 'home', type: 'frozen<address>', kind: 'partition_key', position: 0 },
      ],
      types: [{ keyspace_name: 'shop', type_name: 'address', field_names: ['street'], field_types: ['text'] }],
    });

    const objects = await getKeyspaceObjects(client, 'shop');

    expect(objects?.types.map((t) => [t.name, t.usedBy])).toEqual([['address', ['orders']]]);
  });

  it('reads every kind, each sorted by name (functions and aggregates then by signature)', async () => {
    const fn = (function_name: string, argument_types: string[]): FunctionRow => ({
      keyspace_name: 'shop',
      function_name,
      argument_names: argument_types.map((_, i) => `a${i}`),
      argument_types,
      return_type: 'int',
      language: 'java',
      body: 'return 0;',
      called_on_null_input: true,
    });
    const { client } = fakeClient({
      keyspaces,
      views: [
        { keyspace_name: 'shop', view_name: 'v_b', base_table_name: 't', include_all_columns: true, where_clause: 'k IS NOT NULL' },
        { keyspace_name: 'shop', view_name: 'v_a', base_table_name: 't', include_all_columns: true, where_clause: 'k IS NOT NULL' },
      ],
      columns: [
        { table_name: 'v_a', column_name: 'k', type: 'int', kind: 'partition_key', position: 0 },
        { table_name: 'v_b', column_name: 'k', type: 'int', kind: 'partition_key', position: 0 },
      ],
      types: [
        { keyspace_name: 'shop', type_name: 'outer', field_names: ['inner'], field_types: ['frozen<inner>'] },
        { keyspace_name: 'shop', type_name: 'inner', field_names: ['x'], field_types: ['int'] },
      ],
      functions: [fn('plus', ['int', 'int']), fn('plus', ['bigint', 'bigint']), fn('abs', ['int'])],
      aggregates: [
        { keyspace_name: 'shop', aggregate_name: 'total', argument_types: ['int'], return_type: 'int', state_func: 'plus', state_type: 'int', final_func: null, initcond: '0' },
      ],
    });

    const objects = (await getKeyspaceObjects(client, 'shop'))!;

    expect(objects.views.map((v) => [v.name, v.columns.map((c) => c.name)])).toEqual([
      ['v_a', ['k']],
      ['v_b', ['k']],
    ]);
    expect(objects.types.map((t) => t.name)).toEqual(['inner', 'outer']);
    expect(objects.functions.map((f) => f.signature)).toEqual(['abs(int)', 'plus(bigint, bigint)', 'plus(int, int)']);
    expect(objects.aggregates.map((a) => a.signature)).toEqual(['total(int)']);
  });
});

describe('getTableIndexes and getViews', () => {
  it('reads the indexes of one table, by name', async () => {
    const { client, execute } = fakeClient({
      indexes: [
        { index_name: 'b', kind: 'COMPOSITES', options: { target: 'x' } },
        { index_name: 'a', kind: 'COMPOSITES', options: { target: 'y' } },
      ],
    });
    expect((await getTableIndexes(client, 'shop', 'orders')).map((i) => [i.name, i.table])).toEqual([
      ['a', 'orders'],
      ['b', 'orders'],
    ]);
    expect(execute.mock.calls[0]![1]).toEqual(['shop', 'orders']);
  });

  it('keeps only the views built on the table asked for', async () => {
    const { client } = fakeClient({
      views: [
        { keyspace_name: 'shop', view_name: 'on_orders', base_table_name: 'orders', include_all_columns: true, where_clause: '' },
        { keyspace_name: 'shop', view_name: 'on_users', base_table_name: 'users', include_all_columns: true, where_clause: '' },
      ],
    });
    expect((await getViews(client, 'shop', 'orders')).map((v) => v.name)).toEqual(['on_orders']);
    expect(await getViews(client, 'shop', 'items')).toEqual([]);
  });
});

describe('toTableOptions', () => {
  it('reads the options of a Cassandra 4 table, with the short class names', () => {
    expect(
      toTableOptions({
        comment: "Customer's orders",
        default_time_to_live: 0,
        gc_grace_seconds: 864000,
        compaction: new Map([
          ['class', 'org.apache.cassandra.db.compaction.SizeTieredCompactionStrategy'],
          ['max_threshold', '32'],
        ]),
        compression: new Map([
          ['chunk_length_in_kb', '16'],
          ['class', 'org.apache.cassandra.io.compress.LZ4Compressor'],
        ]),
        caching: new Map([
          ['keys', 'ALL'],
          ['rows_per_partition', 'NONE'],
        ]),
      }),
    ).toEqual({
      comment: "Customer's orders",
      defaultTimeToLive: 0,
      gcGraceSeconds: 864000,
      compaction: 'SizeTieredCompactionStrategy',
      compression: 'LZ4Compressor',
      caching: { keys: 'ALL', rowsPerPartition: 'NONE' },
    });
  });

  it('reads compression turned off, a number of cached rows, and what it cannot read as null', () => {
    expect(
      toTableOptions({
        comment: '',
        default_time_to_live: 3600,
        gc_grace_seconds: 0,
        compaction: {},
        compression: { enabled: 'false' },
        caching: { keys: 'NONE', rows_per_partition: '100' },
      }),
    ).toMatchObject({ defaultTimeToLive: 3600, compaction: null, compression: 'none', caching: { keys: 'NONE', rowsPerPartition: 100 } });
    expect(toTableOptions({ caching: { keys: 'ALL', rows_per_partition: 'SOME' } })).toMatchObject({
      comment: '',
      compression: null,
      caching: null,
    });
  });
});
