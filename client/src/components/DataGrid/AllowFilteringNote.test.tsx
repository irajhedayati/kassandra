// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClusterCapabilities, ColumnInfo, IndexInfo, SchemaChangeResult, TableSchema } from '@kassandra/shared';
import { connectionStatus, mockApi, ok, queryResult, renderWithProviders, screen, waitFor, within } from '../../test/index.js';
import { DataGrid } from './DataGrid.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const col = (name: string, cql_type: string, kind: ColumnInfo['kind'] = 'regular', position = -1): ColumnInfo => ({
  name,
  cql_type,
  kind,
  position,
  clustering_order: 'ASC',
});

const index = (column: string): IndexInfo => ({
  name: `orders_${column}_idx`,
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

const orders = (indexes: IndexInfo[] = [], overrides: Partial<TableSchema> = {}): TableSchema => ({
  keyspace: 'shop',
  table_name: 'orders',
  columns: [
    col('id', 'int', 'partition_key', 0),
    col('placed', 'int', 'clustering', 0),
    col('status', 'text'),
    col('region', 'text'),
    col('total', 'int'),
  ],
  indexes,
  views: [],
  ...overrides,
});

/** The data browser of shop.orders against a fake server whose table gains the indexes created. */
function render({ indexes = [] as IndexInfo[], readOnly = false, schema = undefined as TableSchema | undefined } = {}) {
  let current = indexes;
  const api = mockApi({
    'GET /api/profiles/status': ok(connectionStatus({ readOnly })),
    'GET /api/schema/keyspaces/shop/tables/orders': () => ok(schema ?? orders(current)),
    'GET /api/metadata/shop/orders': ok({}),
    'POST /api/data/shop/orders/rows': queryResult({ success: true, rows: [{ id: 1, placed: 1, status: 'new' }], pagingState: null, hasMorePages: false }),
    'GET /api/schema/capabilities': ok<ClusterCapabilities>({ releaseVersion: '5.0.2', dseVersion: null, sai: true }),
    'POST /api/schema/keyspaces/shop/tables/orders/indexes': () => {
      current = [...current, index('status')];
      return ok<SchemaChangeResult>({ success: true, statements: [{ cql: 'CREATE ...', status: 'applied' }], schemaAgreement: true });
    },
  });
  return { api, ...renderWithProviders(<DataGrid keyspace="shop" table="orders" />) };
}

type User = ReturnType<typeof render>['user'];

/** Type into the filter of each column, then Apply. */
async function filter(user: User, values: Record<string, string>) {
  await screen.findByText('new');
  for (const [column, value] of Object.entries(values)) await user.type(screen.getByLabelText(new RegExp(`^${column}`)), value);
  await user.click(screen.getByRole('button', { name: 'Apply' }));
}

const note = () => screen.queryByRole('note', { name: 'ALLOW FILTERING' });

describe('ALLOW FILTERING note', () => {
  afterEach(() => localStorage.clear());

  it('explains a filter on a column that is neither a key nor indexed, with a Create index shortcut', async () => {
    const { user } = render();
    await filter(user, { status: 'new' });

    await waitFor(() => expect(note()).toBeInTheDocument());
    expect(note()).toHaveTextContent('The filter on status uses ALLOW FILTERING: it is neither part of the primary key nor indexed');
    expect(within(note()!).getByRole('button', { name: 'Create index on status' })).toBeInTheDocument();
  });

  it('names every such column', async () => {
    const { user } = render();
    await filter(user, { status: 'new', region: 'eu', total: '5' });
    await waitFor(() => expect(note()).toHaveTextContent('The filter on status, region and total uses ALLOW FILTERING: they are'));
  });

  it.each([
    ['the partition key', { id: '1' }],
    ['the clustering key', { placed: '1' }],
  ])('shows no note for a filter on %s', async (_what, values) => {
    const { user } = render();
    await filter(user, values);
    await screen.findByText(/filter applied/);
    expect(note()).not.toBeInTheDocument();
  });

  it('shows no note for a filter on an indexed column', async () => {
    const { user } = render({ indexes: [index('status')] });
    await filter(user, { status: 'new' });
    await screen.findByText(/filter applied/);
    expect(note()).not.toBeInTheDocument();
  });

  it('shows no note before any filter is applied', async () => {
    render();
    await screen.findByText('new');
    expect(note()).not.toBeInTheDocument();
  });

  it('opens Create index on the column, and the note goes once the index exists', async () => {
    const { user } = render();
    await filter(user, { status: 'new' });
    await user.click(await screen.findByRole('button', { name: 'Create index on status' }));

    const dialog = screen.getByRole('dialog', { name: 'Create index on shop.orders' });
    expect(within(dialog).getByRole('button', { name: 'Column' })).toHaveTextContent('status');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Create' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(note()).not.toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('can be dismissed for the table, and stays dismissed after a remount', async () => {
    const { user, unmount } = render();
    await filter(user, { status: 'new' });
    await user.click(within((await screen.findByRole('note', { name: 'ALLOW FILTERING' }))).getByRole('button', { name: 'Dismiss for this table' }));
    expect(note()).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('kassandra.filterHint.dismissed')!)).toEqual(['shop.orders']);

    unmount();
    const again = render();
    await filter(again.user, { status: 'new' });
    await screen.findByText(/filter applied/);
    expect(note()).not.toBeInTheDocument();
  });

  it('still shows for another table once dismissed for this one', async () => {
    localStorage.setItem('kassandra.filterHint.dismissed', JSON.stringify(['shop.users']));
    const { user } = render();
    await filter(user, { status: 'new' });
    await waitFor(() => expect(note()).toBeInTheDocument());
  });

  it('offers no shortcut to a read-only profile, nor for a view', async () => {
    const { user, unmount } = render({ readOnly: true });
    await filter(user, { status: 'new' });
    await waitFor(() => expect(note()).toBeInTheDocument());
    expect(within(note()!).queryByRole('button', { name: /^Create index/ })).not.toBeInTheDocument();
    unmount();

    const view = render({
      schema: orders([], { view: { keyspace: 'shop', name: 'orders', baseTable: 'base', whereClause: '', includeAllColumns: true, columns: [], cql: '' } }),
    });
    await filter(view.user, { status: 'new' });
    await waitFor(() => expect(note()).toBeInTheDocument());
    expect(within(note()!).queryByRole('button', { name: /^Create index/ })).not.toBeInTheDocument();
  });
});
