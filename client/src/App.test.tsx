// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { SetupInfo, TableSchema } from '@kassandra/shared';
import {
  act,
  connectionStatus,
  mockApi,
  ok,
  queryResult,
  renderWithProviders,
  screen,
  waitFor,
  waitForQuery,
} from './test/index.js';
import { useSelection } from './state/selection.js';
import { App } from './App.js';

vi.mock('@monaco-editor/react', () => import('./test/monaco.js'));

const schema: TableSchema = {
  keyspace: 'ks',
  table_name: 't',
  columns: [
    { name: 'k', cql_type: 'int', kind: 'partition_key', position: 0, clustering_order: 'ASC' },
    { name: 'v', cql_type: 'text', kind: 'regular', position: -1, clustering_order: 'ASC' },
  ],
};

/** The app connected to `prod` with `ks.t` selected: every request it makes on the way. */
const appRoutes = (readOnly: boolean) => ({
  'GET /api/setup': ok({ firstRun: false } as SetupInfo),
  'GET /api/about': ok({ version: '1.7.0' }),
  'GET /api/profiles': ok([]),
  'GET /api/profiles/status': ok(connectionStatus({ readOnly, keyspace: 'ks' })),
  'GET /api/profiles/prod/favorites': ok([]),
  'GET /api/schema/keyspaces': ok({ keyspaces: ['ks'] }),
  'GET /api/schema/keyspaces/ks/tables': ok({ tables: ['t'] }),
  'GET /api/schema/keyspaces/ks/tables/t': ok(schema),
  'GET /api/metadata/ks/t': ok({}),
  'POST /api/data/ks/t/rows': queryResult({ success: true, rows: [{ k: 1, v: 'a' }], pagingState: null, hasMorePages: false }),
});

const renderApp = (readOnly: boolean) => {
  const api = mockApi(appRoutes(readOnly));
  useSelection.setState({ keyspace: 'ks', table: 't' });
  return { api, ...renderWithProviders(<App />) };
};

const insertTab = () => screen.queryByRole('button', { name: 'Insert Record' });

describe('App', () => {
  it('has no Insert Record tab with a read-only profile', async () => {
    const { queryClient } = renderApp(true);
    await waitForQuery(queryClient, ['connection', 'status']);
    expect(screen.getByRole('button', { name: 'Data Browser' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Table Info' })).toBeInTheDocument();
    expect(insertTab()).not.toBeInTheDocument();
  });

  it('has the Insert Record tab with a writable profile', async () => {
    const { queryClient } = renderApp(false);
    await waitForQuery(queryClient, ['connection', 'status']);
    expect(insertTab()).toBeInTheDocument();
  });

  it('brings the Insert Record tab back when the tab reconnects with a writable profile', async () => {
    const { api, queryClient } = renderApp(true);
    await waitForQuery(queryClient, ['connection', 'status']);
    expect(insertTab()).not.toBeInTheDocument();

    api.set('GET /api/profiles/status', ok(connectionStatus({ readOnly: false, keyspace: 'ks' })));
    await act(() => queryClient.invalidateQueries({ queryKey: ['connection', 'status'] }));

    await waitFor(() => expect(insertTab()).toBeInTheDocument());
  });

  describe('with a materialized view selected', () => {
    const viewSchema: TableSchema = {
      keyspace: 'ks',
      table_name: 't_by_v',
      columns: [
        { name: 'v', cql_type: 'text', kind: 'partition_key', position: 0, clustering_order: 'ASC' },
        { name: 'k', cql_type: 'int', kind: 'clustering', position: 0, clustering_order: 'ASC' },
      ],
      indexes: [],
      views: [],
      view: {
        keyspace: 'ks',
        name: 't_by_v',
        baseTable: 't',
        whereClause: 'v IS NOT NULL AND k IS NOT NULL',
        includeAllColumns: true,
        columns: [],
        cql: '',
      },
    };
    const renderView = () => {
      const api = mockApi({
        ...appRoutes(false),
        'GET /api/schema/keyspaces/ks/tables': ok({ tables: ['t'], views: ['t_by_v'] }),
        'GET /api/schema/keyspaces/ks/tables/t_by_v': ok(viewSchema),
        'GET /api/metadata/ks/t_by_v': ok({}),
        'POST /api/data/ks/t_by_v/rows': queryResult({
          success: true,
          rows: [{ v: 'a', k: 1 }],
          pagingState: null,
          hasMorePages: false,
        }),
      });
      useSelection.setState({ keyspace: 'ks', table: 't_by_v' });
      return { api, ...renderWithProviders(<App />) };
    };

    it('browses it, with no Insert Record tab, marked as a view', async () => {
      const { api, queryClient } = renderView();
      await waitForQuery(queryClient, ['schema', 'ks', 't_by_v']);

      expect(insertTab()).not.toBeInTheDocument();
      expect(screen.getByTitle('Materialized view of t')).toHaveTextContent('view');
      await waitFor(() => expect(api.calls('POST /api/data/ks/t_by_v/rows')).toHaveLength(1));
    });

    it('shows the base table and WHERE clause in Table Info, and the link opens the base table', async () => {
      const { queryClient, user } = renderView();
      await waitForQuery(queryClient, ['schema', 'ks', 't_by_v']);
      await user.click(screen.getByRole('button', { name: 'Table Info' }));

      const definition = await screen.findByRole('region', { name: 'View definition' });
      expect(screen.getByRole('heading', { name: 'View Schema' })).toBeInTheDocument();
      expect(definition).toHaveTextContent('Materialized view of t, with all its columns.');
      expect(definition).toHaveTextContent('v IS NOT NULL AND k IS NOT NULL');

      await user.click(screen.getByRole('button', { name: 't' }));
      expect(useSelection.getState()).toMatchObject({ keyspace: 'ks', table: 't' });
      expect(await screen.findByRole('heading', { name: 'Table Schema' })).toBeInTheDocument();
      expect(insertTab()).toBeInTheDocument();
    });
  });

  it("opens a table's view in the data browser from Table Info", async () => {
    const { api, queryClient, user } = renderApp(false);
    api.set(
      'GET /api/schema/keyspaces/ks/tables/t',
      ok({
        ...schema,
        indexes: [],
        views: [
          { keyspace: 'ks', name: 't_by_v', baseTable: 't', whereClause: 'v IS NOT NULL', includeAllColumns: true, columns: [], cql: '' },
        ],
      }),
    );
    api.set('GET /api/schema/keyspaces/ks/tables/t_by_v', ok({ ...schema, table_name: 't_by_v' }));
    api.set('GET /api/metadata/ks/t_by_v', ok({}));
    api.set('POST /api/data/ks/t_by_v/rows', queryResult({ success: true, rows: [], pagingState: null, hasMorePages: false }));
    await waitForQuery(queryClient, ['connection', 'status']);
    await user.click(screen.getByRole('button', { name: 'Table Info' }));

    await user.click(await screen.findByRole('button', { name: 't_by_v' }));

    expect(useSelection.getState().table).toBe('t_by_v');
    await waitFor(() => expect(api.calls('POST /api/data/ks/t_by_v/rows')).toHaveLength(1));
    expect(screen.queryByRole('region', { name: 'Materialized views' })).not.toBeInTheDocument();
  });

  describe('keyspace panel', () => {
    const keyspaceObjects = {
      replication: { class: 'SimpleStrategy', replication_factor: '1' },
      durableWrites: true,
      views: [],
      types: [],
      functions: [],
      aggregates: [],
    };
    const panel = () => screen.queryByRole('region', { name: 'Keyspace ks' });

    it('opens from the info button next to the keyspace, in place of the table, and closes', async () => {
      const { api, queryClient, user } = renderApp(false);
      api.set('GET /api/schema/keyspaces/ks/objects', ok(keyspaceObjects));
      await waitForQuery(queryClient, ['connection', 'status']);

      const info = screen.getByRole('button', { name: 'Keyspace info' });
      expect(info).toHaveAttribute('aria-pressed', 'false');
      await user.click(info);

      expect(await screen.findByText('No user-defined types in this keyspace.')).toBeInTheDocument();
      expect(info).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByRole('button', { name: 'Data Browser' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Close keyspace panel' }));
      expect(panel()).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Data Browser' })).toBeInTheDocument();
    });

    it('closes when another table is selected', async () => {
      const { api, queryClient, user } = renderApp(false);
      api.set('GET /api/schema/keyspaces/ks/objects', ok(keyspaceObjects));
      api.set('GET /api/schema/keyspaces/ks/tables/u', ok({ ...schema, table_name: 'u' }));
      api.set('GET /api/metadata/ks/u', ok({}));
      api.set('POST /api/data/ks/u/rows', queryResult({ success: true, rows: [], pagingState: null, hasMorePages: false }));
      await waitForQuery(queryClient, ['connection', 'status']);
      await user.click(screen.getByRole('button', { name: 'Keyspace info' }));
      expect(await screen.findByRole('region', { name: 'Keyspace ks' })).toBeInTheDocument();

      act(() => useSelection.getState().setTable('u'));

      expect(panel()).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Data Browser' })).toBeInTheDocument();
    });
  });

  it('renders the CQL editor with the Monaco stand-in', async () => {
    const { queryClient, user } = renderApp(false);
    await waitForQuery(queryClient, ['connection', 'status']);
    const editor = await screen.findByRole('textbox', { name: 'Code editor' });
    await user.type(editor, 'SELECT * FROM ks.t');
    expect(editor).toHaveValue('SELECT * FROM ks.t');
  });
});
