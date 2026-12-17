// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { AlterTableRequest, ColumnInfo, SchemaChangeResult, TableSchema } from '@kassandra/shared';
import {
  connectionStatus,
  mockApi,
  ok,
  renderWithProviders,
  screen,
  waitFor,
  within,
  type ApiHandler,
  type ApiRequest,
} from '../../test/index.js';
import { TableInfo } from '../TableInfo/TableInfo.js';
import { AlterTableDialog } from './AlterTableDialog.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const col = (name: string, cql_type: string, kind: ColumnInfo['kind'] = 'regular', position = -1): ColumnInfo => ({
  name,
  cql_type,
  kind,
  position,
  clustering_order: 'ASC',
});

const orders = (overrides: Partial<TableSchema> = {}): TableSchema => ({
  keyspace: 'shop',
  table_name: 'orders',
  columns: [
    col('customer_id', 'uuid', 'partition_key', 0),
    col('placed_at', 'timestamp', 'clustering', 0),
    col('total', 'decimal'),
    col('notes', 'text'),
  ],
  indexes: [],
  views: [],
  options: {
    comment: 'Orders',
    defaultTimeToLive: 0,
    gcGraceSeconds: 864000,
    compaction: 'SizeTieredCompactionStrategy',
    compression: 'LZ4Compressor',
    caching: { keys: 'ALL', rowsPerPartition: 'NONE' },
  },
  ...overrides,
});

const TABLE = 'PATCH /api/schema/keyspaces/shop/tables/orders';

/** Answers like the server: each statement applied. */
const applyAll = (req: ApiRequest) =>
  ok<SchemaChangeResult>({
    success: true,
    statements: (req.body as AlterTableRequest).changes.map((_, i) => ({ cql: `statement ${i + 1}`, status: 'applied' })),
    schemaAgreement: true,
  });

const render = (schema = orders(), routes: Record<string, ApiHandler> = {}) => {
  const api = mockApi({ [TABLE]: applyAll, ...routes });
  const onClose = vi.fn();
  return { api, onClose, ...renderWithProviders(<AlterTableDialog open schema={schema} onClose={onClose} />) };
};

type User = ReturnType<typeof renderWithProviders>['user'];

/** Pick `option` in the dropdown labelled `label` (within `scope`). */
async function pick(user: User, label: string, option: string, scope: HTMLElement = document.body) {
  await user.click(within(scope).getByRole('button', { name: label }));
  const item = screen.getAllByRole('option').find((o) => o.querySelector('span')?.textContent === option)!;
  await user.click(item.querySelector('button')!);
}

const preview = () => screen.getByRole('region', { name: 'CQL preview' });
const previewItems = () => within(preview()).queryAllByRole('listitem').map((li) => li.textContent);
const applyButton = () => screen.getByRole('button', { name: 'Apply' });
const sentChanges = (api: ReturnType<typeof mockApi>) => (api.calls(TABLE)[0]!.body as AlterTableRequest).changes;

describe('AlterTableDialog', () => {
  it('starts with no changes, and Apply disabled', () => {
    render();
    expect(within(preview()).getByText('No changes yet.')).toBeInTheDocument();
    expect(applyButton()).toBeDisabled();
  });

  it('adds a column, with its type, kind and collection types', async () => {
    const { api, user } = render();

    await user.click(screen.getByRole('button', { name: 'Add column' }));
    const row = screen.getByRole('group', { name: 'New column 1' });
    await user.type(within(row).getByLabelText('New column name'), 'scores');
    await pick(user, 'New column type', 'map', row);
    await pick(user, 'Map value type', 'int', row);
    await user.click(within(row).getByLabelText('frozen'));
    await user.click(screen.getByRole('button', { name: 'Add column' }));
    const second = screen.getByRole('group', { name: 'New column 2' });
    await user.type(within(second).getByLabelText('New column name'), 'region');
    await pick(user, 'New column kind', 'Static', second);

    expect(previewItems()).toEqual([
      'ALTER TABLE "shop"."orders" ADD "scores" frozen<map<text, int>>;',
      'ALTER TABLE "shop"."orders" ADD "region" text STATIC;',
    ]);
    await user.click(applyButton());

    await waitFor(() => expect(api.calls(TABLE)).toHaveLength(1));
    expect(sentChanges(api)).toEqual([
      { kind: 'add_column', name: 'scores', type: 'frozen<map<text, int>>' },
      { kind: 'add_column', name: 'region', type: 'text', static: true },
    ]);
  });

  it('drops columns, offering it for non-key columns only', async () => {
    const { api, user } = render();

    expect(screen.queryByLabelText('Drop customer_id')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Drop placed_at')).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('Drop notes'));
    await user.click(screen.getByLabelText('Drop total'));
    await user.click(screen.getByLabelText('Drop total'));

    expect(previewItems()).toEqual(['ALTER TABLE "shop"."orders" DROP "notes";']);
    await user.click(applyButton());

    await waitFor(() => expect(sentChanges(api)).toEqual([{ kind: 'drop_column', name: 'notes' }]));
  });

  it('renames key columns, offering it for key columns only', async () => {
    const { api, user } = render();

    expect(screen.queryByLabelText('New name for total')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('New name for placed_at'), 'ordered_at');

    expect(previewItems()).toEqual(['ALTER TABLE "shop"."orders" RENAME "placed_at" TO "ordered_at";']);
    await user.click(applyButton());

    await waitFor(() =>
      expect(sentChanges(api)).toEqual([{ kind: 'rename_column', from: 'placed_at', to: 'ordered_at' }]),
    );
  });

  it('explains an invalid change in the preview and disables Apply', async () => {
    const { api, user } = render(orders({ indexes: [{ ...indexOn('notes') }] }));

    await user.click(screen.getByRole('button', { name: 'Add column' }));
    await user.type(screen.getByLabelText('New column name'), 'total');
    await user.click(screen.getByLabelText('Drop notes'));
    await user.type(screen.getByLabelText('New name for placed_at'), 'customer_id');

    expect(previewItems()).toEqual([
      "Add total: Column \"total\" already exists (decimal): Cassandra can't change a column's type",
      'Drop notes: Column "notes" is indexed (orders_notes): drop the index first',
      'Rename placed_at to customer_id: Column "customer_id" already exists',
    ]);
    expect(applyButton()).toBeDisabled();

    // Fixing them enables it again.
    await user.clear(screen.getByLabelText('New column name'));
    await user.type(screen.getByLabelText('New column name'), 'coupon');
    await user.click(screen.getByLabelText('Drop notes'));
    await user.clear(screen.getByLabelText('New name for placed_at'));
    expect(previewItems()).toEqual(['ALTER TABLE "shop"."orders" ADD "coupon" text;']);
    expect(applyButton()).toBeEnabled();
    expect(api.calls(TABLE)).toEqual([]);
  });

  it('explains a static column on a table without clustering columns', async () => {
    const { user } = render(
      orders({ columns: [col('id', 'uuid', 'partition_key', 0), col('email', 'text')] }),
    );
    await user.click(screen.getByRole('button', { name: 'Add column' }));
    await user.type(screen.getByLabelText('New column name'), 'tier');
    await pick(user, 'New column kind', 'Static');

    expect(previewItems()).toEqual(['Add tier: Static column "tier" needs a table with clustering columns']);
    expect(applyButton()).toBeDisabled();
  });

  it('shows the current options and changes only the ones edited', async () => {
    const { api, user } = render();

    expect(screen.getByLabelText('Comment')).toHaveValue('Orders');
    expect(screen.getByLabelText('GC grace (seconds)')).toHaveValue(864000);
    expect(screen.getByRole('button', { name: 'Compaction' })).toHaveTextContent('SizeTiered');
    expect(screen.getByRole('button', { name: 'Compression' })).toHaveTextContent('LZ4');

    await user.clear(screen.getByLabelText('GC grace (seconds)'));
    await user.type(screen.getByLabelText('GC grace (seconds)'), '3600');
    await pick(user, 'Compression', 'None');
    await user.clear(screen.getByLabelText(/^Cached rows per partition/));
    await user.type(screen.getByLabelText(/^Cached rows per partition/), '100');

    expect(previewItems()).toEqual([
      `ALTER TABLE "shop"."orders" WITH gc_grace_seconds = 3600 AND compression = {'enabled': false} AND caching = {'keys': 'ALL', 'rows_per_partition': '100'};`,
    ]);
    await user.click(applyButton());
    await waitFor(() =>
      expect(sentChanges(api)).toEqual([
        {
          kind: 'options',
          options: { gcGraceSeconds: 3600, compression: 'none', caching: { keys: 'ALL', rowsPerPartition: 100 } },
        },
      ]),
    );
  });

  it('explains an invalid option value', async () => {
    const { user } = render();
    await user.clear(screen.getByLabelText('Default TTL (seconds)'));
    expect(previewItems()).toEqual(['Change options: Default TTL must be a whole number of 0 or more']);
    expect(applyButton()).toBeDisabled();
  });

  it('reports each statement after Apply, including a failure and the ones skipped', async () => {
    const { user } = render(orders(), {
      [TABLE]: ok<SchemaChangeResult>({
        success: false,
        statements: [
          { cql: 'ALTER TABLE "shop"."orders" ADD "coupon" text', status: 'applied' },
          { cql: 'ALTER TABLE "shop"."orders" DROP "notes"', status: 'failed', error: 'Cannot drop column notes' },
          { cql: 'ALTER TABLE "shop"."orders" RENAME "placed_at" TO "at"', status: 'skipped' },
        ],
        schemaAgreement: true,
        message: 'Cannot drop column notes',
      }),
    });
    await user.click(screen.getByRole('button', { name: 'Add column' }));
    await user.type(screen.getByLabelText('New column name'), 'coupon');
    await user.click(screen.getByLabelText('Drop notes'));
    await user.type(screen.getByLabelText('New name for placed_at'), 'at');
    await user.click(applyButton());

    const report = await screen.findByTestId('alter-report');
    expect([...report.querySelectorAll('li')].map((li) => [li.dataset.status, li.textContent])).toEqual([
      ['applied', 'ALTER TABLE "shop"."orders" ADD "coupon" text;Applied'],
      ['failed', 'ALTER TABLE "shop"."orders" DROP "notes";Cannot drop column notes'],
      ['skipped', 'ALTER TABLE "shop"."orders" RENAME "placed_at" TO "at";Skipped (an earlier statement failed)'],
    ]);
    expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it("warns when the nodes didn't agree on the schema in time", async () => {
    const { user } = render(orders(), {
      [TABLE]: ok<SchemaChangeResult>({
        success: true,
        statements: [{ cql: 'ALTER TABLE "shop"."orders" DROP "notes"', status: 'applied' }],
        schemaAgreement: false,
        message: "The change was made, but the nodes didn't agree on the schema within 10 s.",
      }),
    });
    await user.click(screen.getByLabelText('Drop notes'));
    await user.click(applyButton());

    expect(await screen.findByText(/didn't agree on the schema within 10 s/)).toBeInTheDocument();
  });
});

const indexOn = (column: string) => ({
  name: `orders_${column}`,
  table: 'orders',
  kind: 'COMPOSITES',
  implementation: 'secondary' as const,
  target: column,
  column,
  targetType: null,
  className: null,
  options: {},
  cql: '',
});

describe('Alter table in Table Info', () => {
  const routes = (schema: TableSchema, readOnly = false) => ({
    [`GET /api/schema/keyspaces/${schema.keyspace}/tables/${schema.table_name}`]: ok(schema),
    [`GET /api/metadata/${schema.keyspace}/${schema.table_name}`]: ok({}),
    'GET /api/profiles/status': ok(connectionStatus({ readOnly })),
  });

  it('opens the dialog, and refreshes the table after Apply', async () => {
    const api = mockApi({ ...routes(orders()), [TABLE]: applyAll });
    const { user, queryClient } = renderWithProviders(<TableInfo keyspace="shop" table="orders" />);
    await waitFor(() => expect(queryClient.getQueryState(['connection', 'status'])?.status).toBe('success'));

    await user.click(await screen.findByRole('button', { name: 'Alter table' }));
    const dialog = screen.getByRole('dialog', { name: 'Alter table shop.orders' });
    await user.click(within(dialog).getByLabelText('Drop notes'));
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));

    await within(dialog).findByText('The table was altered.');
    await waitFor(() => expect(api.calls('GET /api/schema/keyspaces/shop/tables/orders')).toHaveLength(2));
    expect(api.calls('GET /api/metadata/shop/orders').length).toBeGreaterThanOrEqual(2);
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    ['a read-only profile', orders(), true],
    ['a materialized view', orders({ table_name: 'orders', view: { keyspace: 'shop', name: 'orders', baseTable: 'base', whereClause: '', includeAllColumns: true, columns: [], cql: '' } }), false],
    ['a system keyspace', orders({ keyspace: 'system_auth' }), false],
  ])('is not offered for %s', async (_what, schema, readOnly) => {
    mockApi(routes(schema, readOnly));
    const { queryClient } = renderWithProviders(<TableInfo keyspace={schema.keyspace} table="orders" />);
    await waitFor(() => expect(queryClient.getQueryState(['connection', 'status'])?.status).toBe('success'));
    await screen.findByRole('button', { name: 'Show CQL' });
    expect(screen.queryByRole('button', { name: 'Alter table' })).not.toBeInTheDocument();
  });
});
