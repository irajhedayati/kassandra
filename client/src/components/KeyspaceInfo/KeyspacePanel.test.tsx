// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { KeyspaceObjects } from '@kassandra/shared';
import { apiError, connectionStatus, mockApi, ok, renderWithProviders, screen, waitFor, within } from '../../test/index.js';
import { KeyspacePanel } from './KeyspacePanel.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const ADDRESS_CQL = 'CREATE TYPE shop.address (\n    street text,\n    zip int\n);';

const objects = (overrides: Partial<KeyspaceObjects> = {}): KeyspaceObjects => ({
  replication: { class: 'org.apache.cassandra.locator.NetworkTopologyStrategy', dc2: '2', dc1: '3' },
  durableWrites: true,
  views: [],
  types: [
    {
      keyspace: 'shop',
      name: 'address',
      fields: [
        { name: 'street', type: 'text' },
        { name: 'zip', type: 'int' },
      ],
      usedBy: ['customers', 'orders'],
      cql: ADDRESS_CQL,
    },
    {
      keyspace: 'shop',
      name: 'customer',
      fields: [{ name: 'home', type: 'frozen<address>' }],
      usedBy: [],
      cql: 'CREATE TYPE shop.customer (\n    home frozen<address>\n);',
    },
  ],
  functions: [
    {
      keyspace: 'shop',
      name: 'twice',
      signature: 'twice(int)',
      arguments: [{ name: 'x', type: 'int' }],
      returnType: 'int',
      language: 'java',
      body: 'return x * 2;',
      calledOnNullInput: false,
      cql: 'CREATE FUNCTION shop.twice(x int)\n    RETURNS NULL ON NULL INPUT\n    RETURNS int\n    LANGUAGE java\n    AS $$return x * 2;$$;',
    },
  ],
  aggregates: [
    {
      keyspace: 'shop',
      name: 'average',
      signature: 'average(int)',
      argumentTypes: ['int'],
      returnType: 'double',
      stateFunction: 'avg_state',
      stateType: 'frozen<tuple<int, bigint>>',
      finalFunction: 'avg_final',
      initialCondition: '(0, 0)',
      cql: 'CREATE AGGREGATE shop.average(int) ...;',
    },
    {
      keyspace: 'shop',
      name: 'total',
      signature: 'total(int)',
      argumentTypes: ['int'],
      returnType: 'int',
      stateFunction: 'plus',
      stateType: 'int',
      finalFunction: null,
      initialCondition: null,
      cql: 'CREATE AGGREGATE shop.total(int) ...;',
    },
  ],
  ...overrides,
});

const render = (data: KeyspaceObjects = objects()) => {
  const api = mockApi({
    'GET /api/schema/keyspaces/shop/objects': ok(data),
    'GET /api/profiles/status': ok(connectionStatus()),
  });
  return { api, ...renderWithProviders(<KeyspacePanel keyspace="shop" onClose={() => {}} />) };
};

const section = (name: string) => screen.getByRole('region', { name });
/** The text of each term/value pair of a <dl>, as "term: value". */
const facts = (el: HTMLElement) =>
  [...el.querySelectorAll('dt')].map((dt) => `${dt.textContent}: ${dt.nextElementSibling?.textContent}`);

describe('KeyspacePanel', () => {
  it('shows the replication strategy, the factor of each datacenter and durable writes', async () => {
    render();
    await screen.findByRole('region', { name: 'Replication' });
    expect(facts(section('Replication'))).toEqual([
      'Strategy: NetworkTopologyStrategy',
      'dc1: 3',
      'dc2: 2',
      'Durable writes: Yes',
    ]);
  });

  it('lists the types with their fields and the tables using them', async () => {
    render();
    const types = await screen.findByRole('region', { name: 'User-defined types' });
    expect(within(types).getByRole('heading', { name: /User-defined types/ })).toHaveTextContent('(2)');

    const address = within(types).getByRole('article', { name: 'type shop.address' });
    expect(within(address).getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual(['streettext', 'zipint']);
    expect(address).toHaveTextContent('Used by customers, orders');
    expect(within(types).getByRole('article', { name: 'type shop.customer' })).toHaveTextContent(
      'Not used by any table',
    );
  });

  it('shows each function with its return type, language, null handling and body in a read-only editor', async () => {
    render();
    const fn = await screen.findByRole('article', { name: 'function shop.twice(int)' });
    expect(within(fn).getByRole('heading', { name: 'twice(int)' })).toBeInTheDocument();
    expect(facts(fn)).toEqual(['Returns: int', 'Language: java', 'On null input: Returns null']);
    const body = within(fn).getByLabelText('Code editor');
    expect(body).toHaveValue('return x * 2;');
    expect(body).toHaveAttribute('readonly');
  });

  it('shows each aggregate with its state and final functions, state type and initial condition', async () => {
    render();
    const average = await screen.findByRole('article', { name: 'aggregate shop.average(int)' });
    expect(facts(average)).toEqual([
      'State function: avg_state',
      'State type: frozen<tuple<int, bigint>>',
      'Final function: avg_final',
      'Initial condition: (0, 0)',
      'Returns: double',
    ]);
    expect(facts(screen.getByRole('article', { name: 'aggregate shop.total(int)' }))).toEqual([
      'State function: plus',
      'State type: int',
      'Final function: None',
      'Initial condition: None',
      'Returns: int',
    ]);
  });

  it('says so for a keyspace without types, functions or aggregates', async () => {
    render(objects({ replication: { class: 'SimpleStrategy', replication_factor: '1' }, durableWrites: false, types: [], functions: [], aggregates: [] }));

    expect(await screen.findByText('No user-defined types in this keyspace.')).toBeInTheDocument();
    expect(screen.getByText('No user-defined functions in this keyspace.')).toBeInTheDocument();
    expect(screen.getByText('No user-defined aggregates in this keyspace.')).toBeInTheDocument();
    expect(facts(section('Replication'))).toEqual(['Strategy: SimpleStrategy', 'replication_factor: 1', 'Durable writes: No']);
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
  });

  it("shows an object's CREATE statement in the Show CQL dialog, without asking the server", async () => {
    const { api, user } = render();
    const address = await screen.findByRole('article', { name: 'type shop.address' });

    await user.click(within(address).getByRole('button', { name: 'Show CQL' }));

    const dialog = screen.getByRole('dialog', { name: 'CQL for type shop.address' });
    expect(within(dialog).getByLabelText('Code editor')).toHaveValue(ADDRESS_CQL);
    expect(api.takeUnexpected()).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it("copies an object's CREATE statement", async () => {
    const { user } = render();
    const fn = await screen.findByRole('article', { name: 'function shop.twice(int)' });

    await user.click(within(fn).getByRole('button', { name: 'Copy' }));

    expect(await within(fn).findByRole('status')).toHaveTextContent('Copied');
    expect(await navigator.clipboard.readText()).toBe(objects().functions[0]!.cql);
  });

  it('shows the CQL of the whole keyspace from the server', async () => {
    const { api, user } = render();
    api.set('GET /api/schema/keyspaces/shop/cql', ok({ cql: "CREATE KEYSPACE shop WITH replication = {...};" }));
    await screen.findByRole('region', { name: 'Replication' });

    await user.click(screen.getAllByRole('button', { name: 'Show CQL' })[0]!);

    const dialog = screen.getByRole('dialog', { name: 'CQL for keyspace shop' });
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Code editor')).toHaveValue('CREATE KEYSPACE shop WITH replication = {...};'),
    );
  });

  it('shows the error when the keyspace cannot be read', async () => {
    mockApi({
      'GET /api/schema/keyspaces/shop/objects': apiError('Keyspace shop not found.', 404),
      'GET /api/profiles/status': ok(connectionStatus()),
    });
    renderWithProviders(<KeyspacePanel keyspace="shop" onClose={() => {}} />);
    expect(await screen.findByText('Failed to load the keyspace: Keyspace shop not found.')).toBeInTheDocument();
  });
});
