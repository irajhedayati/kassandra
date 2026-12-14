// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { QueryHistoryEntry, QueryHistoryPage } from '@kassandra/shared';
import { mockApi, ok, renderWithProviders, screen, waitFor, within } from '../../test/index.js';
import { CqlEditor } from '../CqlEditor/CqlEditor.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const entry = (overrides: Partial<QueryHistoryEntry> = {}): QueryHistoryEntry => ({
  id: 'h1',
  profile: 'dev',
  query: 'SELECT * FROM ks.t WHERE k = :k AND day = :day',
  params: [
    { name: 'k', type: 'int', value: '7' },
    { name: 'day', type: 'date', value: '2026-12-01' },
  ],
  started_at: new Date(Date.now() - 5 * 60_000).toISOString(),
  duration_ms: 42,
  statements: 1,
  outcome: 'success',
  error: null,
  ...overrides,
});

const failed = entry({
  id: 'h2',
  query: 'INSERT INTO ks.t (k) VALUES (1);\nINSERT INTO ks.missing (k) VALUES (2)',
  params: [],
  statements: 2,
  outcome: 'partial',
  error: 'unconfigured table missing',
});

const page = (entries: QueryHistoryEntry[], next_cursor: string | null = null) => ok<QueryHistoryPage>({ entries, next_cursor });

async function openHistory(routes: Parameters<typeof mockApi>[0]) {
  const api = mockApi(routes);
  const view = renderWithProviders(<CqlEditor />);
  await view.user.click(screen.getByRole('button', { name: 'History' }));
  const dialog = await screen.findByRole('dialog', { name: 'Query history' });
  return { api, ...view, dialog };
}

// The history's entries (the editor's selects have options of their own).
const options = () => within(screen.getByRole('dialog', { name: 'Query history' })).getAllByRole('option');

describe('HistoryDialog', () => {
  it("lists the profile's runs with their outcome, duration and statement count", async () => {
    await openHistory({ 'GET /api/history': page([entry(), failed]) });
    const [first, second] = await waitFor(() => {
      expect(options()).toHaveLength(2);
      return options();
    });
    expect(within(first!).getByText('Succeeded')).toBeInTheDocument();
    expect(within(first!).getByText('5 minutes ago')).toBeInTheDocument();
    expect(within(first!).getByText(/42 ms/)).toBeInTheDocument();
    expect(within(first!).getByText(/1 statement$/)).toBeInTheDocument();
    expect(within(first!).getByText(':k (int) = 7, :day (date) = 2026-12-01')).toBeInTheDocument();
    expect(within(second!).getByText('Partly failed')).toBeInTheDocument();
    expect(within(second!).getByText(/2 statements/)).toBeInTheDocument();
    expect(within(second!).getByText('unconfigured table missing')).toBeInTheDocument();
  });

  it('opens an entry in the editor with its text and the parameters panel restored', async () => {
    const { user } = await openHistory({ 'GET /api/history': page([entry()]) });
    await user.click(await screen.findByRole('button', { name: 'Open' }));

    expect(screen.queryByRole('dialog', { name: 'Query history' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Code editor')).toHaveValue('SELECT * FROM ks.t WHERE k = :k AND day = :day');
    expect(screen.getByLabelText('Type of :k')).toHaveValue('int');
    expect(screen.getByLabelText('Value of :k')).toHaveValue('7');
    expect(screen.getByLabelText('Type of :day')).toHaveValue('date');
    expect(screen.getByLabelText('Value of :day')).toHaveValue('2026-12-01');
  });

  it('chooses with the arrow keys and opens with Enter', async () => {
    const { user } = await openHistory({ 'GET /api/history': page([entry(), failed]) });
    await waitFor(() => expect(options()).toHaveLength(2));
    expect(options()[0]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{ArrowDown}');
    expect(options()[1]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowDown}'); // stays on the last one
    expect(options()[1]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Enter}');

    expect(screen.queryByRole('dialog', { name: 'Query history' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Code editor')).toHaveValue(failed.query);
  });

  it('closes with Esc', async () => {
    const { user } = await openHistory({ 'GET /api/history': page([entry()]) });
    await within(screen.getByRole('dialog', { name: 'Query history' })).findAllByRole('option');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Query history' })).not.toBeInTheDocument();
  });

  it('saves an entry as a saved query from a pre-filled dialog', async () => {
    const { api, user } = await openHistory({
      'GET /api/history': page([entry()]),
      'POST /api/saved-queries': ok({ id: 's1' }),
    });
    await user.click(await screen.findByRole('button', { name: 'Save as query' }));

    expect(screen.getByRole('heading', { name: 'Save query' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/SELECT \* FROM shop.orders/)).toHaveValue(entry().query);
    expect(screen.getByText('Parameters: :k (int), :day (date)')).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText('Orders by user'), 'Rows by day');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.calls('POST /api/saved-queries')).toHaveLength(1));
    expect(api.calls('POST /api/saved-queries')[0]!.body).toEqual({
      name: 'Rows by day',
      description: '',
      query: entry().query,
      paramTypes: { k: 'int', day: 'date' },
    });
    // Back in the history once saved.
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Save query' })).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: 'Query history' })).toBeInTheDocument();
  });

  it('clears the history after confirmation', async () => {
    const { api, user } = await openHistory({
      'GET /api/history': page([entry(), failed]),
      'DELETE /api/history': ok(null),
    });
    await waitFor(() => expect(options()).toHaveLength(2));

    await user.click(screen.getByRole('button', { name: 'Clear history' }));
    const confirm = screen.getByRole('dialog', { name: 'Clear history' });
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(api.calls('DELETE /api/history')).toEqual([]);

    api.set('GET /api/history', page([]));
    await user.click(screen.getByRole('button', { name: 'Clear history' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Clear history' })).getByRole('button', { name: 'Clear history' }));

    await waitFor(() => expect(api.calls('DELETE /api/history')).toHaveLength(1));
    expect(await screen.findByText(/No queries yet/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Clear history' })).not.toBeInTheDocument();
  });

  it('deletes one entry', async () => {
    const { api, user } = await openHistory({
      'GET /api/history': page([entry(), failed]),
      'DELETE /api/history/h2': ok(null),
    });
    await waitFor(() => expect(options()).toHaveLength(2));
    api.set('GET /api/history', page([entry()]));
    await user.click(within(options()[1]!).getByRole('button', { name: 'Delete from history' }));

    await waitFor(() => expect(options()).toHaveLength(1));
    expect(api.calls('DELETE /api/history/h2')).toHaveLength(1);
  });

  it('searches, and loads the next page', async () => {
    const { api, user } = await openHistory({
      'GET /api/history': (req) => {
        const url = new URL(req.url, 'http://localhost');
        if (url.searchParams.get('cursor') === 'c1') return page([failed]);
        if (url.searchParams.get('search') === 'missing') return page([failed]);
        return page([entry()], 'c1');
      },
    });
    await waitFor(() => expect(options()).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(options()).toHaveLength(2));
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Search history'), 'missing');
    await waitFor(() => expect(api.calls('GET /api/history').at(-1)!.url).toBe('/api/history?search=missing'));
    await waitFor(() => expect(options()).toHaveLength(1));
    expect(within(options()[0]!).getByText('Partly failed')).toBeInTheDocument();
  });

  it('says when there is nothing yet', async () => {
    await openHistory({ 'GET /api/history': page([]) });
    expect(await screen.findByText(/No queries yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear history' })).toBeDisabled();
  });
});
