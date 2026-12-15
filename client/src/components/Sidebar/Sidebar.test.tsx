// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROFILE } from '@kassandra/shared';
import { connectionStatus, mockApi, ok, renderWithProviders, screen, waitFor, waitForQuery, within } from '../../test/index.js';
import { useSelection } from '../../state/selection.js';
import { ConnectionPanel } from './ConnectionPanel.js';
import { SchemaNavigator } from './SchemaNavigator.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const schemaRoutes = (readOnly: boolean) => ({
  'GET /api/profiles/status': ok(connectionStatus({ readOnly, keyspace: 'ks' })),
  'GET /api/profiles/prod/favorites': ok([]),
  'GET /api/schema/keyspaces': ok({ keyspaces: ['ks'] }),
  'GET /api/schema/keyspaces/ks/tables': ok({ tables: ['t'] }),
});

describe('SchemaNavigator', () => {
  it('has no create keyspace or create table buttons with a read-only profile', async () => {
    mockApi(schemaRoutes(true));
    useSelection.setState({ keyspace: 'ks' });
    renderWithProviders(<SchemaNavigator />);
    // Until the status arrives the profile counts as writable, so wait for the buttons to go.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Create keyspace' })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Create table' })).not.toBeInTheDocument();
    expect(await screen.findByText('Select table')).toBeInTheDocument();
  });

  it('has both with a writable profile', async () => {
    mockApi(schemaRoutes(false));
    useSelection.setState({ keyspace: 'ks' });
    const { queryClient } = renderWithProviders(<SchemaNavigator />);
    await waitForQuery(queryClient, ['connection', 'status']);
    expect(screen.getByRole('button', { name: 'Create keyspace' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Create table' })).toBeEnabled();
  });
});

describe('SchemaNavigator tables and views', () => {
  const openTables = async (user: ReturnType<typeof renderWithProviders>['user'], placeholder: string) =>
    user.click(await screen.findByRole('button', { name: new RegExp(placeholder) }));

  it('lists the views under their own heading, after the tables, and selects one', async () => {
    mockApi({
      ...schemaRoutes(false),
      'GET /api/schema/keyspaces/ks/tables': ok({ tables: ['orders', 'users'], views: ['users_by_email'] }),
    });
    useSelection.setState({ keyspace: 'ks', table: null });
    const { user } = renderWithProviders(<SchemaNavigator />);

    await openTables(user, 'Select table or view');
    const list = screen.getByRole('list');
    // Headings are presentational rows, not options.
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Select table or view',
      'Tables',
      'orders',
      'users',
      'Views',
      'users_by_email',
    ]);
    await user.click(within(list).getByRole('button', { name: 'users_by_email' }));
    expect(useSelection.getState().table).toBe('users_by_email');
  });

  it('hides a heading whose entries the search filters out', async () => {
    mockApi({
      ...schemaRoutes(false),
      'GET /api/schema/keyspaces/ks/tables': ok({ tables: ['orders'], views: ['users_by_email'] }),
    });
    useSelection.setState({ keyspace: 'ks', table: null });
    const { user } = renderWithProviders(<SchemaNavigator />);

    await openTables(user, 'Select table or view');
    await user.type(screen.getByPlaceholderText('Search…'), 'email');
    expect(screen.queryByText('Tables')).not.toBeInTheDocument();
    expect(screen.getByText('Views')).toBeInTheDocument();
    // Enter picks the first match, as without headings.
    await user.keyboard('{ArrowDown}{Enter}');
    expect(useSelection.getState().table).toBe('users_by_email');
  });

  it('has no headings in a keyspace without views', async () => {
    mockApi({ ...schemaRoutes(false), 'GET /api/schema/keyspaces/ks/tables': ok({ tables: ['t'], views: [] }) });
    useSelection.setState({ keyspace: 'ks', table: null });
    const { user } = renderWithProviders(<SchemaNavigator />);

    await openTables(user, 'Select table');
    expect(screen.queryByText('Tables')).not.toBeInTheDocument();
    expect(screen.queryByText('Views')).not.toBeInTheDocument();
  });
});

describe('SchemaNavigator Show CQL', () => {
  it('is disabled until a keyspace is selected', async () => {
    mockApi(schemaRoutes(false));
    renderWithProviders(<SchemaNavigator />);
    expect(screen.getByRole('button', { name: 'Show keyspace CQL' })).toBeDisabled();
    await screen.findByText('Select keyspace');
  });

  it('shows the CREATE KEYSPACE statement of the selected keyspace, system ones included', async () => {
    const cql = "CREATE KEYSPACE system_auth WITH replication = {'class': 'org.apache.cassandra.locator.SimpleStrategy', 'replication_factor': '1'} AND durable_writes = true;";
    mockApi({
      ...schemaRoutes(true),
      'GET /api/schema/keyspaces/system_auth/tables': ok({ tables: ['roles'] }),
      'GET /api/schema/keyspaces/system_auth/cql': ok({ cql }),
    });
    useSelection.setState({ keyspace: 'system_auth' });
    const { user } = renderWithProviders(<SchemaNavigator />);

    // Read-only profiles have it too: it only reads the schema.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Create keyspace' })).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Show keyspace CQL' }));

    const dialog = await screen.findByRole('dialog', { name: 'CQL for keyspace system_auth' });
    await waitFor(() => expect(within(dialog).getByLabelText('Code editor')).toHaveValue(cql));
  });
});

describe('ConnectionPanel', () => {
  const panelRoutes = (readOnly: boolean) => ({
    'GET /api/profiles': ok([{ ...DEFAULT_PROFILE, name: 'prod', read_only: readOnly }]),
    'GET /api/profiles/status': ok(connectionStatus({ readOnly })),
  });

  it('shows a Read-only badge while connected with a read-only profile', async () => {
    mockApi(panelRoutes(true));
    renderWithProviders(<ConnectionPanel />);
    expect(await screen.findByText(/Connected as/)).toBeInTheDocument();
    expect(screen.getByText('Read-only')).toBeInTheDocument();
  });

  it('shows no badge with a writable profile', async () => {
    mockApi(panelRoutes(false));
    renderWithProviders(<ConnectionPanel />);
    expect(await screen.findByText(/Connected as/)).toBeInTheDocument();
    expect(screen.queryByText('Read-only')).not.toBeInTheDocument();
  });
});
