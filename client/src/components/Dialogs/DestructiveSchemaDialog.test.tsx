// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { KeyspaceObjects, SchemaChangeResult, TableSchema } from '@kassandra/shared';
import {
  connectionStatus,
  mockApi,
  ok,
  renderWithProviders,
  screen,
  waitFor,
  within,
  type ApiHandler,
} from '../../test/index.js';
import { useSelection } from '../../state/selection.js';
import { KeyspacePanel } from '../KeyspaceInfo/KeyspacePanel.js';
import { TableInfo } from '../TableInfo/TableInfo.js';
import { DestructiveSchemaDialog, type DestructiveAction } from './DestructiveSchemaDialog.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const orders = (overrides: Partial<TableSchema> = {}): TableSchema => ({
  keyspace: 'shop',
  table_name: 'orders',
  columns: [{ name: 'id', cql_type: 'uuid', kind: 'partition_key', position: 0, clustering_order: 'ASC' }],
  indexes: [],
  views: [],
  ...overrides,
});

const done = (cql: string): SchemaChangeResult => ({
  success: true,
  statements: [{ cql, status: 'applied' }],
  schemaAgreement: true,
});

const ROUTES: Record<string, ApiHandler> = {
  'POST /api/schema/keyspaces/shop/tables/orders/truncate': ok(done('TRUNCATE TABLE "shop"."orders"')),
  'DELETE /api/schema/keyspaces/shop/tables/orders': ok(done('DROP TABLE "shop"."orders"')),
  'DELETE /api/schema/keyspaces/shop': ok(done('DROP KEYSPACE "shop"')),
  'GET /api/schema/keyspaces/shop/tables': ok({ tables: ['orders', 'users'], views: ['orders_by_day'] }),
  'GET /api/schema/keyspaces': ok({ keyspaces: ['other'] }),
};

const render = (action: DestructiveAction, routes: Record<string, ApiHandler> = {}) => {
  const api = mockApi({ ...ROUTES, ...routes });
  const onClose = vi.fn();
  return { api, onClose, ...renderWithProviders(<DestructiveSchemaDialog action={action} onClose={onClose} />) };
};

const confirmInput = () => screen.getByLabelText(/^Type .* to confirm$/);

describe('DestructiveSchemaDialog', () => {
  it("can't be confirmed without the exact name, by the button or with Enter", async () => {
    const { api, user } = render({ kind: 'drop_table', schema: orders() });
    const button = screen.getByRole('button', { name: 'Drop table' });
    const route = 'DELETE /api/schema/keyspaces/shop/tables/orders';

    expect(button).toBeDisabled();
    for (const attempt of ['order', 'Orders', 'orders ', 'shop.orders']) {
      await user.clear(confirmInput());
      await user.type(confirmInput(), attempt);
      expect(button).toBeDisabled();
      await user.keyboard('{Enter}');
    }
    expect(api.calls(route)).toEqual([]);

    await user.clear(confirmInput());
    await user.type(confirmInput(), 'orders');
    expect(button).toBeEnabled();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(api.calls(route)).toHaveLength(1));
  });

  it('truncates a table after saying what is lost, and reloads its rows', async () => {
    const { api, onClose, user, queryClient } = render({ kind: 'truncate_table', schema: orders() });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const dialog = screen.getByRole('dialog', { name: 'Truncate table shop.orders' });
    expect(dialog).toHaveTextContent('Every row of shop.orders is deleted on every node');
    expect(dialog).toHaveTextContent("This can't be undone.");
    expect(dialog).toHaveTextContent('TRUNCATE TABLE "shop"."orders";');

    await user.type(confirmInput(), 'orders');
    await user.click(screen.getByRole('button', { name: 'Truncate' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.calls('POST /api/schema/keyspaces/shop/tables/orders/truncate')).toHaveLength(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['data', 'shop', 'orders'] });
  });

  it('drops a table, deselects it and refreshes the table list', async () => {
    useSelection.setState({ keyspace: 'shop', table: 'orders' });
    const { onClose, user, queryClient } = render({ kind: 'drop_table', schema: orders() });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    await user.type(confirmInput(), 'orders');
    await user.click(screen.getByRole('button', { name: 'Drop table' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(useSelection.getState()).toMatchObject({ keyspace: 'shop', table: null });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['schema', 'tables', 'shop'] });
  });

  it('refuses to drop a table that has views, with no way to confirm', () => {
    render({
      kind: 'drop_table',
      schema: orders({
        views: [{ keyspace: 'shop', name: 'orders_by_day', baseTable: 'orders', whereClause: '', includeAllColumns: true, columns: [], cql: '' }],
      }),
    });
    expect(screen.getByText('orders has materialized views (orders_by_day): drop them before the table')).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Type .* to confirm$/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Drop table' })).toBeDisabled();
  });

  it('drops a keyspace, saying how much goes with it, and deselects it', async () => {
    useSelection.setState({ keyspace: 'shop', table: 'orders' });
    const { api, onClose, user, queryClient } = render({ kind: 'drop_keyspace', keyspace: 'shop' });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    const dialog = screen.getByRole('dialog', { name: 'Drop keyspace shop' });
    await waitFor(() => expect(dialog).toHaveTextContent('(2 tables, 1 materialized view)'));
    expect(dialog).toHaveTextContent('Kassandra forgets it as a favorite');
    await user.type(confirmInput(), 'shop');
    await user.click(screen.getByRole('button', { name: 'Drop keyspace' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.calls('DELETE /api/schema/keyspaces/shop')).toHaveLength(1);
    expect(useSelection.getState()).toMatchObject({ keyspace: null, table: null });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['schema', 'keyspaces'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['favorites'] });
  });

  it("shows Cassandra's error and keeps the selection when the change fails", async () => {
    useSelection.setState({ keyspace: 'shop', table: 'orders' });
    const { onClose, user } = render(
      { kind: 'drop_table', schema: orders() },
      {
        'DELETE /api/schema/keyspaces/shop/tables/orders': ok<SchemaChangeResult>({
          success: false,
          statements: [{ cql: 'DROP TABLE "shop"."orders"', status: 'failed', error: 'Unauthorized' }],
          schemaAgreement: true,
          message: 'Unauthorized',
        }),
      },
    );
    await user.type(confirmInput(), 'orders');
    await user.click(screen.getByRole('button', { name: 'Drop table' }));

    expect(await screen.findByText('Unauthorized')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
    expect(useSelection.getState()).toMatchObject({ keyspace: 'shop', table: 'orders' });
  });

  it('shows the schema agreement warning before closing, and deselects on Close', async () => {
    useSelection.setState({ keyspace: 'shop', table: 'orders' });
    const { onClose, user } = render(
      { kind: 'drop_table', schema: orders() },
      {
        'DELETE /api/schema/keyspaces/shop/tables/orders': ok<SchemaChangeResult>({
          ...done('DROP TABLE "shop"."orders"'),
          schemaAgreement: false,
          message: "The change was made, but the nodes didn't agree on the schema within 10 s.",
        }),
      },
    );
    await user.type(confirmInput(), 'orders');
    await user.click(screen.getByRole('button', { name: 'Drop table' }));

    expect(await screen.findByText(/didn't agree on the schema within 10 s/)).toBeInTheDocument();
    expect(useSelection.getState().table).toBe('orders');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
    expect(useSelection.getState().table).toBeNull();
  });
});

describe('where the actions are offered', () => {
  const tableRoutes = (schema: TableSchema, readOnly = false) => ({
    [`GET /api/schema/keyspaces/${schema.keyspace}/tables/${schema.table_name}`]: ok(schema),
    [`GET /api/metadata/${schema.keyspace}/${schema.table_name}`]: ok({}),
    'GET /api/profiles/status': ok(connectionStatus({ readOnly })),
  });

  it('offers Truncate and Drop table in Table Info, each opening its confirmation', async () => {
    mockApi(tableRoutes(orders()));
    const { user } = renderWithProviders(<TableInfo keyspace="shop" table="orders" />);

    await user.click(await screen.findByRole('button', { name: 'Truncate' }));
    const truncate = screen.getByRole('dialog', { name: 'Truncate table shop.orders' });
    await user.click(within(truncate).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Drop table' }));
    expect(screen.getByRole('dialog', { name: 'Drop table shop.orders' })).toBeInTheDocument();
  });

  it.each([
    ['a read-only profile', orders(), true],
    ['a system keyspace', orders({ keyspace: 'system_auth' }), false],
    [
      'a materialized view',
      orders({ view: { keyspace: 'shop', name: 'orders', baseTable: 'base', whereClause: '', includeAllColumns: true, columns: [], cql: '' } }),
      false,
    ],
  ])('offers neither in Table Info for %s', async (_what, schema, readOnly) => {
    mockApi(tableRoutes(schema, readOnly));
    const { queryClient } = renderWithProviders(<TableInfo keyspace={schema.keyspace} table="orders" />);
    await screen.findByRole('button', { name: 'Show CQL' });
    await waitFor(() => expect(queryClient.getQueryState(['connection', 'status'])?.status).toBe('success'));
    expect(screen.queryByRole('button', { name: 'Truncate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Drop table' })).not.toBeInTheDocument();
  });

  const objects: KeyspaceObjects = {
    replication: { class: 'SimpleStrategy', replication_factor: '1' },
    durableWrites: true,
    views: [],
    types: [],
    functions: [],
    aggregates: [],
  };

  it('offers Drop keyspace in the keyspace panel', async () => {
    mockApi({
      'GET /api/schema/keyspaces/shop/objects': ok(objects),
      'GET /api/profiles/status': ok(connectionStatus()),
      'GET /api/schema/keyspaces/shop/tables': ok({ tables: [], views: [] }),
    });
    const { user } = renderWithProviders(<KeyspacePanel keyspace="shop" onClose={() => {}} />);

    await user.click(await screen.findByRole('button', { name: 'Drop keyspace' }));
    const dialog = screen.getByRole('dialog', { name: 'Drop keyspace shop' });
    expect(within(dialog).getByRole('button', { name: 'Drop keyspace' })).toBeDisabled();
  });

  it.each([
    ['a read-only profile', 'shop', true],
    ['a system keyspace', 'system_auth', false],
  ])('offers no Drop keyspace for %s', async (_what, keyspace, readOnly) => {
    mockApi({
      [`GET /api/schema/keyspaces/${keyspace}/objects`]: ok(objects),
      'GET /api/profiles/status': ok(connectionStatus({ readOnly })),
    });
    const { queryClient } = renderWithProviders(<KeyspacePanel keyspace={keyspace} onClose={() => {}} />);
    await screen.findByRole('region', { name: 'Replication' });
    await waitFor(() => expect(queryClient.getQueryState(['connection', 'status'])?.status).toBe('success'));
    expect(screen.queryByRole('button', { name: 'Drop keyspace' })).not.toBeInTheDocument();
  });
});
