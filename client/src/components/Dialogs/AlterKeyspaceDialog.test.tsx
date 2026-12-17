// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { AlterKeyspaceRequest, KeyspaceObjects, SchemaChangeResult } from '@kassandra/shared';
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
import { KeyspacePanel } from '../KeyspaceInfo/KeyspacePanel.js';
import { AlterKeyspaceDialog } from './AlterKeyspaceDialog.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const ROUTE = 'PATCH /api/schema/keyspaces/shop';
const SIMPLE = { class: 'org.apache.cassandra.locator.SimpleStrategy', replication_factor: '1' };
const NTS = { class: 'org.apache.cassandra.locator.NetworkTopologyStrategy', dc2: '2', dc1: '3' };

const applied = (): SchemaChangeResult => ({
  success: true,
  statements: [{ cql: 'ALTER KEYSPACE "shop" WITH ...', status: 'applied' }],
  schemaAgreement: true,
});

const render = (replication: Record<string, string>, durableWrites = true, routes: Record<string, ApiHandler> = {}) => {
  const api = mockApi({
    [ROUTE]: ok(applied()),
    'GET /api/profiles/datacenters': ok({ datacenters: ['dc1', 'dc2', 'dc3'] }),
    ...routes,
  });
  return {
    api,
    ...renderWithProviders(
      <AlterKeyspaceDialog open keyspace="shop" replication={replication} durableWrites={durableWrites} onClose={() => {}} />,
    ),
  };
};

const sent = (api: ReturnType<typeof mockApi>) => api.calls(ROUTE)[0]!.body as AlterKeyspaceRequest;
const applyButton = () => screen.getByRole('button', { name: 'Apply' });
const advice = () => screen.queryByRole('note', { name: 'After changing the replication' });
const preview = () => screen.getByText(/^ALTER KEYSPACE/);

describe('AlterKeyspaceDialog', () => {
  it('starts at the current settings, with nothing to apply', () => {
    render(NTS, false);
    expect(screen.getByRole('button', { name: 'Replication strategy' })).toHaveTextContent('NetworkTopologyStrategy');
    expect(screen.getByLabelText('Datacenter 1')).toHaveValue('dc1');
    expect(screen.getByLabelText('Replicas in datacenter 1')).toHaveValue(3);
    expect(screen.getByLabelText('Datacenter 2')).toHaveValue('dc2');
    expect(screen.getByLabelText('Replicas in datacenter 2')).toHaveValue(2);
    expect(screen.getByLabelText('Durable writes')).not.toBeChecked();
    expect(screen.getByText('No changes yet.')).toBeInTheDocument();
    expect(applyButton()).toBeDisabled();
    expect(advice()).not.toBeInTheDocument();
  });

  it('changes the replication factor of SimpleStrategy, with the repair warning', async () => {
    const { api, user } = render(SIMPLE);
    expect(screen.getByLabelText('Replication factor')).toHaveValue(1);

    await user.clear(screen.getByLabelText('Replication factor'));
    await user.type(screen.getByLabelText('Replication factor'), '3');

    expect(preview()).toHaveTextContent(
      `ALTER KEYSPACE "shop" WITH REPLICATION = {'class': 'SimpleStrategy', 'replication_factor': 3};`,
    );
    expect(advice()).toHaveTextContent(/run a full repair \(nodetool repair -full\) on each node/);
    expect(advice()).not.toHaveTextContent('cleanup');
    await user.click(applyButton());

    expect(await screen.findByText('The keyspace was altered.')).toBeInTheDocument();
    expect(sent(api)).toEqual({ replication: { strategy: 'SimpleStrategy', replicationFactor: 3 } });
  });

  it('changes the replicas of a NetworkTopologyStrategy datacenter, and suggests a cleanup when lowered', async () => {
    const { api, user } = render(NTS);

    await user.clear(screen.getByLabelText('Replicas in datacenter 2'));
    await user.type(screen.getByLabelText('Replicas in datacenter 2'), '3');
    expect(preview()).toHaveTextContent(
      `ALTER KEYSPACE "shop" WITH REPLICATION = {'class': 'NetworkTopologyStrategy', 'dc1': 3, 'dc2': 3};`,
    );
    expect(advice()).toHaveTextContent(/nodetool repair -full/);
    expect(advice()).not.toHaveTextContent(/rebuild|cleanup/);

    await user.clear(screen.getByLabelText('Replicas in datacenter 1'));
    await user.type(screen.getByLabelText('Replicas in datacenter 1'), '2');
    expect(advice()).toHaveTextContent('run nodetool cleanup on each node');

    await user.click(applyButton());
    await waitFor(() =>
      expect(sent(api)).toEqual({ replication: { strategy: 'NetworkTopologyStrategy', datacenters: { dc1: 2, dc2: 3 } } }),
    );
  });

  it('adds a datacenter from the suggestions, saying to rebuild its nodes', async () => {
    const { user } = render(NTS);
    await waitFor(() =>
      expect([...document.querySelectorAll('datalist option')].map((o) => (o as HTMLOptionElement).value)).toEqual([
        'dc1',
        'dc2',
        'dc3',
      ]),
    );

    await user.click(screen.getByRole('button', { name: 'Add datacenter' }));
    await user.type(screen.getByLabelText('Datacenter 3'), 'dc3');

    expect(screen.getByLabelText('Datacenter 3')).toHaveAttribute('list', document.querySelector('datalist')!.id);
    expect(advice()).toHaveTextContent('For the new datacenter dc3, run nodetool rebuild -- dc1 on each of its nodes');
  });

  it('changes durable writes alone, without the replication warning', async () => {
    const { api, user } = render(SIMPLE);
    await user.click(screen.getByLabelText('Durable writes'));

    expect(preview()).toHaveTextContent('ALTER KEYSPACE "shop" WITH DURABLE_WRITES = false;');
    expect(advice()).not.toBeInTheDocument();
    await user.click(applyButton());
    await waitFor(() => expect(sent(api)).toEqual({ durableWrites: false }));
  });

  it('explains an invalid replication factor and disables Apply', async () => {
    const { user } = render(SIMPLE);
    await user.clear(screen.getByLabelText('Replication factor'));
    await user.type(screen.getByLabelText('Replication factor'), '0');

    expect(screen.getByText('Replication factor must be a whole number of at least 1')).toBeInTheDocument();
    expect(applyButton()).toBeDisabled();
  });

  it("shows Cassandra's error when the change fails", async () => {
    const { user } = render(SIMPLE, true, {
      [ROUTE]: ok<SchemaChangeResult>({
        success: false,
        statements: [{ cql: 'ALTER KEYSPACE "shop" ...', status: 'failed', error: 'Unrecognized strategy option' }],
        schemaAgreement: true,
        message: 'Unrecognized strategy option',
      }),
    });
    await user.click(screen.getByLabelText('Durable writes'));
    await user.click(applyButton());

    expect(await screen.findByText('Unrecognized strategy option')).toBeInTheDocument();
    expect(screen.queryByText('The keyspace was altered.')).not.toBeInTheDocument();
  });

  it('says so for a strategy Kassandra cannot set', () => {
    render({ class: 'org.apache.cassandra.locator.EverywhereStrategy' });
    expect(screen.getByText(/This keyspace uses EverywhereStrategy/)).toBeInTheDocument();
  });
});

describe('Alter keyspace in the keyspace panel', () => {
  const objects = (replication: Record<string, string>): KeyspaceObjects => ({
    replication,
    durableWrites: true,
    views: [],
    types: [],
    functions: [],
    aggregates: [],
  });

  it('opens the dialog with the current replication', async () => {
    mockApi({
      'GET /api/schema/keyspaces/shop/objects': ok(objects(NTS)),
      'GET /api/profiles/status': ok(connectionStatus()),
      'GET /api/profiles/datacenters': ok({ datacenters: [] }),
    });
    const { user } = renderWithProviders(<KeyspacePanel keyspace="shop" onClose={() => {}} />);

    await user.click(await screen.findByRole('button', { name: 'Alter keyspace' }));

    const dialog = screen.getByRole('dialog', { name: 'Alter keyspace shop' });
    expect(within(dialog).getByLabelText('Datacenter 1')).toHaveValue('dc1');
  });

  it.each([
    ['a read-only profile', 'shop', true],
    ['a system keyspace', 'system_auth', false],
  ])('is not offered for %s', async (_what, keyspace, readOnly) => {
    mockApi({
      [`GET /api/schema/keyspaces/${keyspace}/objects`]: ok(objects(SIMPLE)),
      'GET /api/profiles/status': ok(connectionStatus({ readOnly })),
    });
    const { queryClient } = renderWithProviders(<KeyspacePanel keyspace={keyspace} onClose={() => {}} />);
    await screen.findByRole('region', { name: 'Replication' });
    await waitFor(() => expect(queryClient.getQueryState(['connection', 'status'])?.status).toBe('success'));
    expect(screen.queryByRole('button', { name: 'Alter keyspace' })).not.toBeInTheDocument();
  });
});
