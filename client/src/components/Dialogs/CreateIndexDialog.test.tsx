// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { ClusterCapabilities, ColumnInfo, CreateIndexRequest, IndexInfo, SchemaChangeResult, TableSchema } from '@kassandra/shared';
import { connectionStatus, mockApi, ok, renderWithProviders, screen, waitFor, within } from '../../test/index.js';
import { TableInfo } from '../TableInfo/TableInfo.js';
import { CreateIndexDialog } from './CreateIndexDialog.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const col = (name: string, cql_type: string, kind: ColumnInfo['kind'] = 'regular', position = -1): ColumnInfo => ({
  name,
  cql_type,
  kind,
  position,
  clustering_order: 'ASC',
});

const index = (name: string, column: string, targetType: IndexInfo['targetType'] = null): IndexInfo => ({
  name,
  table: 'orders',
  kind: 'COMPOSITES',
  implementation: 'secondary',
  target: column,
  column,
  targetType,
  className: null,
  options: {},
  cql: '',
});

const orders = (indexes: IndexInfo[] = []): TableSchema => ({
  keyspace: 'shop',
  table_name: 'orders',
  columns: [
    col('id', 'uuid', 'partition_key', 0),
    col('status', 'text'),
    col('attrs', 'map<text, text>'),
    col('tags', 'frozen<set<text>>'),
    col('hits', 'counter'),
  ],
  indexes,
  views: [],
});

const CAPABILITIES = 'GET /api/schema/capabilities';
const CREATE = 'POST /api/schema/keyspaces/shop/tables/orders/indexes';
const applied = (): SchemaChangeResult => ({ success: true, statements: [{ cql: 'CREATE ...', status: 'applied' }], schemaAgreement: true });
const capabilities = (sai: boolean): ClusterCapabilities =>
  sai ? { releaseVersion: '5.0.2', dseVersion: null, sai: true } : { releaseVersion: '4.1.3', dseVersion: null, sai: false };

const renderDialog = (sai = true, schema = orders(), initialColumn?: string) => {
  const api = mockApi({ [CAPABILITIES]: ok(capabilities(sai)), [CREATE]: ok(applied()) });
  const onClose = vi.fn();
  return {
    api,
    onClose,
    ...renderWithProviders(<CreateIndexDialog open schema={schema} initialColumn={initialColumn} onClose={onClose} />),
  };
};

type User = ReturnType<typeof renderWithProviders>['user'];
async function pick(user: User, label: string, option: string) {
  await user.click(screen.getByRole('button', { name: label }));
  const item = screen.getAllByRole('option').find((o) => o.querySelector('span')?.textContent === option)!;
  await user.click(item.querySelector('button')!);
}
const preview = () => screen.getByText(/^CREATE (CUSTOM )?INDEX/);
const createButton = () => screen.getByRole('button', { name: 'Create' });

describe('CreateIndexDialog', () => {
  it('starts with SAI where the cluster supports it, and the suggested name', async () => {
    const { api, onClose, user } = renderDialog(true);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Kind' })).toHaveTextContent('SAI (storage-attached)'));
    expect(screen.getByRole('button', { name: 'Column' })).toHaveTextContent('status');
    expect(screen.getByLabelText('Name')).toHaveValue('orders_status_idx');
    expect(preview()).toHaveTextContent(`CREATE CUSTOM INDEX "orders_status_idx" ON "shop"."orders" ("status") USING 'StorageAttachedIndex';`);

    await user.click(createButton());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.calls(CREATE)[0]!.body).toEqual({ column: 'status', target: 'column', kind: 'sai', name: 'orders_status_idx', ifNotExists: false });
  });

  it('defaults to a secondary index where SAI is not supported, and explains SAI if picked', async () => {
    const { user } = renderDialog(false);

    await waitFor(() => expect(screen.getByText('SAI needs Cassandra 5.0+ or DSE 6.8+; this cluster runs 4.1.3.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Kind' })).toHaveTextContent('Secondary');
    expect(preview()).toHaveTextContent('CREATE INDEX "orders_status_idx" ON "shop"."orders" ("status");');

    await pick(user, 'Kind', 'SAI (storage-attached)');
    expect(screen.getByText(/^SAI indexes need Cassandra 5.0 or later/)).toBeInTheDocument();
    expect(createButton()).toBeDisabled();
  });

  it("indexes a map's values, keys or entries, naming keys and entries indexes after the target", async () => {
    const { api, user } = renderDialog(true);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Kind' })).toHaveTextContent('SAI'));

    await pick(user, 'Column', 'attrs');
    expect(screen.getByRole('button', { name: 'Target' })).toHaveTextContent('Values');
    expect(screen.getByLabelText('Name')).toHaveValue('orders_attrs_idx');
    await pick(user, 'Target', 'Keys');
    expect(screen.getByLabelText('Name')).toHaveValue('orders_attrs_keys_idx');
    expect(preview()).toHaveTextContent(`ON "shop"."orders" (KEYS("attrs")) USING 'StorageAttachedIndex';`);

    await user.click(createButton());
    await waitFor(() => expect((api.calls(CREATE)[0]!.body as CreateIndexRequest).target).toBe('keys'));
  });

  it('indexes a frozen collection as a whole, and offers no counter or lone partition key column', async () => {
    const { user } = renderDialog(true);
    await pick(user, 'Column', 'tags');
    expect(screen.getByText('Indexes the whole frozen value of the frozen<set<text>>.')).toBeInTheDocument();
    expect(preview()).toHaveTextContent('(FULL("tags"))');

    await user.click(screen.getByRole('button', { name: 'Column' }));
    const offered = screen.getAllByRole('option').map((o) => o.querySelector('span')?.textContent);
    expect(offered).toEqual(['status', 'attrs', 'tags']);
  });

  it('keeps an edited name when the column changes', async () => {
    const { user } = renderDialog(true);
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'by_status');
    await pick(user, 'Column', 'attrs');
    expect(screen.getByLabelText('Name')).toHaveValue('by_status');
  });

  it('explains an index that already exists and disables Create, unless IF NOT EXISTS', async () => {
    const { user } = renderDialog(true, orders([index('orders_status_idx', 'status')]));
    await waitFor(() => expect(screen.getByText('"status" is already indexed by orders_status_idx')).toBeInTheDocument());
    expect(createButton()).toBeDisabled();

    await user.click(screen.getByLabelText('IF NOT EXISTS'));
    expect(preview()).toHaveTextContent('CREATE CUSTOM INDEX IF NOT EXISTS');
    expect(createButton()).toBeEnabled();
  });

  it('starts at the column it was opened for', async () => {
    renderDialog(true, orders(), 'attrs');
    expect(screen.getByRole('button', { name: 'Column' })).toHaveTextContent('attrs');
    expect(screen.getByLabelText('Name')).toHaveValue('orders_attrs_idx');
  });

  it("shows Cassandra's error when the index can't be created", async () => {
    const { user } = renderDialog(true);
    mockApi({
      [CAPABILITIES]: ok(capabilities(true)),
      [CREATE]: ok<SchemaChangeResult>({
        success: false,
        statements: [{ cql: 'CREATE ...', status: 'failed', error: 'Cannot create index on a column of a view' }],
        schemaAgreement: true,
        message: 'Cannot create index on a column of a view',
      }),
    });
    await waitFor(() => expect(createButton()).toBeEnabled());
    await user.click(createButton());
    expect(await screen.findByText('Cannot create index on a column of a view')).toBeInTheDocument();
  });
});

describe('Indexes in Table Info', () => {
  /** A fake server whose table gains and loses indexes as the routes are called. */
  function server(readOnly = false) {
    let indexes: IndexInfo[] = [index('orders_attrs_keys_idx', 'attrs', 'keys')];
    const api = mockApi({
      'GET /api/schema/keyspaces/shop/tables/orders': () => ok(orders(indexes)),
      'GET /api/metadata/shop/orders': ok({}),
      'GET /api/profiles/status': ok(connectionStatus({ readOnly })),
      [CAPABILITIES]: ok(capabilities(true)),
      [CREATE]: (req) => {
        const body = req.body as CreateIndexRequest;
        indexes = [...indexes, index(body.name!, body.column)];
        return ok(applied());
      },
      'DELETE /api/schema/keyspaces/shop/tables/orders/indexes/orders_attrs_keys_idx': () => {
        indexes = [];
        return ok(applied());
      },
    });
    return { api, ...renderWithProviders(<TableInfo keyspace="shop" table="orders" />) };
  }
  const section = () => screen.getByRole('region', { name: 'Indexes' });

  it('lists a new index without a reload', async () => {
    const { user } = server();
    await user.click(await within(await screen.findByRole('region', { name: 'Indexes' })).findByRole('button', { name: 'Create index' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Kind' })).toHaveTextContent('SAI'));
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(within(section()).getByText('orders_status_idx')).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(section()).getByRole('heading')).toHaveTextContent('Indexes (2)');
  });

  it('drops an index after confirmation, and keeps it on Cancel', async () => {
    const { api, user } = server();
    const drop = await within(await screen.findByRole('region', { name: 'Indexes' })).findByRole('button', {
      name: 'Drop orders_attrs_keys_idx',
    });
    await user.click(drop);
    const dialog = screen.getByRole('dialog', { name: 'Drop index orders_attrs_keys_idx?' });
    expect(dialog).toHaveTextContent('Queries that filter on KEYS(attrs) without the partition key will need ALLOW FILTERING again');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(api.calls('DELETE /api/schema/keyspaces/shop/tables/orders/indexes/orders_attrs_keys_idx')).toEqual([]);

    await user.click(drop);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Drop index' }));

    await waitFor(() => expect(within(section()).getByText('This table has no secondary indexes.')).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers neither Create index nor Drop to a read-only profile', async () => {
    const { queryClient } = server(true);
    await screen.findByRole('region', { name: 'Indexes' });
    await waitFor(() => expect(queryClient.getQueryState(['connection', 'status'])?.status).toBe('success'));
    expect(within(section()).queryByRole('button', { name: 'Create index' })).not.toBeInTheDocument();
    expect(within(section()).queryByRole('button', { name: /^Drop/ })).not.toBeInTheDocument();
  });
});
