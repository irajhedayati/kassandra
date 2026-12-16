// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { TableSchema } from '@kassandra/shared';
import { apiError, connectionStatus, mockApi, ok, renderWithProviders, screen, waitFor, within } from '../../test/index.js';
import { CqlEditor } from '../CqlEditor/CqlEditor.js';
import { TableInfo } from '../TableInfo/TableInfo.js';
import { ShowCqlDialog } from './ShowCqlDialog.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const TABLE_CQL = [
  'CREATE TABLE shop.orders (',
  '    id uuid PRIMARY KEY,',
  '    total int',
  ") WITH comment = 'Orders';",
  '',
  'CREATE INDEX orders_total ON shop.orders (total);',
].join('\n');

const KEYSPACE_CQL =
  "CREATE KEYSPACE shop WITH replication = {'class': 'org.apache.cassandra.locator.SimpleStrategy', 'replication_factor': '1'} AND durable_writes = true;";

const schema: TableSchema = {
  keyspace: 'shop',
  table_name: 'orders',
  columns: [
    { name: 'id', cql_type: 'uuid', kind: 'partition_key', position: 0, clustering_order: 'ASC' },
    { name: 'total', cql_type: 'int', kind: 'regular', position: -1, clustering_order: 'ASC' },
  ],
};

const TABLE_ROUTE = 'GET /api/schema/keyspaces/shop/tables/orders/cql';

/** Table Info for shop.orders next to the CQL editor, as in the app. */
function renderTableInfo() {
  const api = mockApi({
    'GET /api/schema/keyspaces/shop/tables/orders': ok(schema),
    'GET /api/metadata/shop/orders': ok({}),
    'GET /api/profiles/status': ok(connectionStatus()),
    [TABLE_ROUTE]: ok({ cql: TABLE_CQL }),
  });
  const view = renderWithProviders(
    <>
      <TableInfo keyspace="shop" table="orders" />
      <CqlEditor />
    </>,
  );
  return { api, ...view };
}

async function openTableCql() {
  const view = renderTableInfo();
  await view.user.click(await screen.findByRole('button', { name: 'Show CQL' }));
  const dialog = await screen.findByRole('dialog', { name: 'CQL for shop.orders' });
  await waitFor(() => expect(within(dialog).getByLabelText('Code editor')).toHaveValue(TABLE_CQL));
  return { ...view, dialog };
}

describe('Show CQL', () => {
  it('shows the CREATE TABLE statement of the table, read-only', async () => {
    const { api, dialog } = await openTableCql();
    expect(within(dialog).getByLabelText('Code editor')).toHaveAttribute('readonly');
    expect(api.calls(TABLE_ROUTE)).toHaveLength(1);
  });

  it('copies the statement to the clipboard', async () => {
    const { user, dialog } = await openTableCql();

    await user.click(within(dialog).getByRole('button', { name: 'Copy' }));

    expect(await within(dialog).findByRole('status')).toHaveTextContent('Copied');
    expect(await navigator.clipboard.readText()).toBe(TABLE_CQL);
  });

  it('opens the statement in the CQL editor and closes', async () => {
    const { user, dialog } = await openTableCql();

    await user.click(within(dialog).getByRole('button', { name: 'Open in CQL editor' }));

    expect(screen.queryByRole('dialog', { name: 'CQL for shop.orders' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Code editor')).toHaveValue(TABLE_CQL);
  });

  it('closes with Esc and fetches the statement again when reopened', async () => {
    const { api, user } = await openTableCql();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show CQL' }));
    await screen.findByRole('dialog', { name: 'CQL for shop.orders' });
    await waitFor(() => expect(api.calls(TABLE_ROUTE)).toHaveLength(2));
  });

  it('shows the CREATE KEYSPACE statement for a keyspace', async () => {
    mockApi({ 'GET /api/schema/keyspaces/shop/cql': ok({ cql: KEYSPACE_CQL }) });
    renderWithProviders(<ShowCqlDialog target={{ keyspace: 'shop' }} onClose={() => {}} />);

    const dialog = await screen.findByRole('dialog', { name: 'CQL for keyspace shop' });
    await waitFor(() => expect(within(dialog).getByLabelText('Code editor')).toHaveValue(KEYSPACE_CQL));
  });

  it('shows the error, with nothing to copy or open, when the server has no statement', async () => {
    mockApi({ 'GET /api/schema/keyspaces/gone/cql': apiError('Keyspace gone not found.', 404) });
    renderWithProviders(<ShowCqlDialog target={{ keyspace: 'gone' }} onClose={() => {}} />);

    expect(await screen.findByText('Failed to load the CQL: Keyspace gone not found.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open in CQL editor' })).toBeDisabled();
  });
});
