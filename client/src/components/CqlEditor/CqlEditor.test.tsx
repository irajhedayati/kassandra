// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { QueryResult } from '@kassandra/shared';
import { apiError, mockApi, ok, queryResult, renderWithProviders, screen, waitFor } from '../../test/index.js';
import { CqlEditor } from './CqlEditor.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const rows = (overrides: Partial<QueryResult> = {}) =>
  queryResult({ success: true, rows: [{ k: 1 }], pagingState: null, hasMorePages: false, ...overrides });

const entry = { id: 'h1', profile: 'dev' };

async function typeQuery(user: ReturnType<typeof renderWithProviders>['user'], text: string) {
  await user.type(screen.getByLabelText('Code editor'), text);
}

describe('CqlEditor query history', () => {
  it('records a successful run with its text, parameters, statement count and duration', async () => {
    const api = mockApi({ 'POST /api/cql': rows(), 'POST /api/history': ok(entry) });
    const { user } = renderWithProviders(<CqlEditor />);
    await typeQuery(user, 'SELECT * FROM ks.t WHERE k = :k');
    await user.selectOptions(screen.getByLabelText('Type of :k'), 'int');
    await user.type(screen.getByLabelText('Value of :k'), '7');
    await user.click(screen.getByRole('button', { name: 'Execute Query' }));

    await waitFor(() => expect(api.calls('POST /api/history')).toHaveLength(1));
    const body = api.calls('POST /api/history')[0]!.body as Record<string, unknown>;
    expect(body).toEqual({
      query: 'SELECT * FROM ks.t WHERE k = :k',
      params: [{ name: 'k', type: 'int', value: '7' }],
      started_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      duration_ms: expect.any(Number),
      statements: 1,
      outcome: 'success',
      error: null,
    });
  });

  it('records one entry for a multi-statement run, with the error of the failing statement', async () => {
    const api = mockApi({
      'POST /api/cql': (req) =>
        String((req.body as { query: string }).query).includes('missing')
          ? queryResult({ success: false, message: 'unconfigured table missing' })
          : rows({ rows: [] }),
      'POST /api/history': ok(entry),
    });
    const { user } = renderWithProviders(<CqlEditor />);
    const text = 'INSERT INTO ks.t (k) VALUES (1); INSERT INTO ks.missing (k) VALUES (2); SELECT * FROM ks.t';
    await typeQuery(user, text);
    await user.click(screen.getByRole('button', { name: 'Execute Query' }));

    await waitFor(() => expect(api.calls('POST /api/history')).toHaveLength(1));
    expect(api.calls('POST /api/cql')).toHaveLength(2);
    expect(api.calls('POST /api/history')[0]!.body).toMatchObject({
      query: text,
      params: [],
      statements: 2,
      outcome: 'partial',
      error: 'unconfigured table missing',
    });
  });

  it('records a run whose first statement fails as failed', async () => {
    const api = mockApi({
      'POST /api/cql': queryResult({ success: false, message: 'line 1:0 no viable alternative' }),
      'POST /api/history': ok(entry),
    });
    const { user } = renderWithProviders(<CqlEditor />);
    await typeQuery(user, 'SELEC 1');
    await user.click(screen.getByRole('button', { name: 'Execute Query' }));

    await waitFor(() => expect(api.calls('POST /api/history')).toHaveLength(1));
    expect(api.calls('POST /api/history')[0]!.body).toMatchObject({
      statements: 1,
      outcome: 'failed',
      error: 'line 1:0 no viable alternative',
    });
  });

  it('does not record Next page', async () => {
    const api = mockApi({
      'POST /api/cql': rows({ pagingState: 'cGFnZQ==', hasMorePages: true }),
      'POST /api/history': ok(entry),
    });
    const { user } = renderWithProviders(<CqlEditor />);
    await typeQuery(user, 'SELECT * FROM ks.t');
    await user.click(screen.getByRole('button', { name: 'Execute Query' }));
    await waitFor(() => expect(api.calls('POST /api/history')).toHaveLength(1));

    await user.click(await screen.findByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(api.calls('POST /api/cql')).toHaveLength(2));
    expect(api.calls('POST /api/cql')[1]!.body).toMatchObject({ pagingState: 'cGFnZQ==' });
    expect(api.calls('POST /api/history')).toHaveLength(1);
  });

  it('records nothing when nothing runs', async () => {
    const api = mockApi({});
    const { user } = renderWithProviders(<CqlEditor />);
    await typeQuery(user, 'SELECT * FROM ks.a; SELECT * FROM ks.b');
    await user.click(screen.getByRole('button', { name: 'Execute Query' }));
    expect(await screen.findByText(/Only one SELECT statement is allowed/)).toBeInTheDocument();
    expect(api.calls('POST /api/history')).toEqual([]);
  });

  it('keeps the result when the history cannot be recorded', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const api = mockApi({ 'POST /api/cql': rows(), 'POST /api/history': apiError('Not connected.', 409) });
    const { user } = renderWithProviders(<CqlEditor />);
    await typeQuery(user, 'SELECT * FROM ks.t');
    await user.click(screen.getByRole('button', { name: 'Execute Query' }));

    await waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not record'), expect.anything()));
    expect(api.calls('POST /api/history')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Execute Query' })).toBeEnabled();
    expect(screen.queryByText('Not connected.')).not.toBeInTheDocument();
  });
});
