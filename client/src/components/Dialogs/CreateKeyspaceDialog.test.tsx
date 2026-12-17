// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { CreateKeyspaceRequest } from '@kassandra/shared';
import { mockApi, ok, renderWithProviders, screen, waitFor } from '../../test/index.js';
import { CreateKeyspaceDialog } from './CreateKeyspaceDialog.js';

const ROUTE = 'POST /api/schema/keyspaces';

const render = () => {
  const api = mockApi({
    [ROUTE]: (req) => ok({ keyspace: (req.body as CreateKeyspaceRequest).name }),
    'GET /api/profiles/datacenters': ok({ datacenters: ['dc1'] }),
    'GET /api/schema/keyspaces': ok({ keyspaces: [] }),
  });
  return { api, ...renderWithProviders(<CreateKeyspaceDialog open onClose={() => {}} />) };
};

const nameInput = () => screen.getByPlaceholderText('my_keyspace');

describe('CreateKeyspaceDialog', () => {
  it('creates a keyspace with SimpleStrategy and its replication factor', async () => {
    const { api, user } = render();
    await user.type(nameInput(), 'shop');
    await user.clear(screen.getByLabelText('Replication factor'));
    await user.type(screen.getByLabelText('Replication factor'), '3');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(api.calls(ROUTE)).toHaveLength(1));
    expect(api.calls(ROUTE)[0]!.body).toEqual({
      name: 'shop',
      strategy: 'SimpleStrategy',
      replicationFactor: 3,
      durableWrites: true,
      ifNotExists: false,
    });
  });

  it('creates a keyspace with NetworkTopologyStrategy and the replicas of each datacenter', async () => {
    const { api, user } = render();
    await user.type(nameInput(), 'shop');
    await user.click(screen.getByRole('button', { name: 'Replication strategy' }));
    await user.click(screen.getByRole('button', { name: /^NetworkTopologyStrategy/ }));
    await user.type(screen.getByLabelText('Datacenter 1'), 'dc1');

    expect(screen.getByText(/'class': 'NetworkTopologyStrategy', 'dc1': 3/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(api.calls(ROUTE)).toHaveLength(1));
    expect(api.calls(ROUTE)[0]!.body).toMatchObject({
      strategy: 'NetworkTopologyStrategy',
      datacenters: { dc1: 3 },
    });
  });
});
