// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { CqlExecRequest, QueryResult } from '@kassandra/shared';
import {
  apiError,
  captureDownloads,
  mockApi,
  ok,
  queryResult,
  renderWithProviders,
  screen,
  waitFor,
  within,
  streamedFile,
  type ApiRequest,
} from '../../test/index.js';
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

describe('CqlEditor consistency', () => {
  /** Replies like the server: reports the level used; SELECTs have a second page. */
  const reply = (req: ApiRequest) => {
    const body = req.body as CqlExecRequest;
    const select = body.query.startsWith('SELECT');
    return queryResult({
      success: true,
      rows: select ? [{ k: 1 }] : [],
      pagingState: select && !body.pagingState ? 'page-2' : null,
      hasMorePages: select && !body.pagingState,
      consistency: body.consistency ?? 'LOCAL_QUORUM',
      ...(/ IF /.test(body.query) ? { serialConsistency: body.serialConsistency ?? 'SERIAL' } : {}),
    });
  };

  const routes = () => mockApi({ 'POST /api/cql': reply, 'POST /api/history': ok(entry) });
  const sent = (api: ReturnType<typeof mockApi>) => api.calls('POST /api/cql').map((c) => c.body as CqlExecRequest);
  const consistencySelect = () => screen.getByLabelText('Consistency level');
  const serialSelect = () => screen.getByLabelText('Serial consistency');
  const execute = (user: ReturnType<typeof renderWithProviders>['user']) =>
    user.click(screen.getByRole('button', { name: 'Execute Query' }));
  const report = () => screen.getByTestId('cql-report');

  it("defaults to the profile's level, sending no override", async () => {
    const api = routes();
    const { user } = renderWithProviders(<CqlEditor profileName="prod" profileConsistency="LOCAL_QUORUM" />);
    expect(consistencySelect()).toHaveValue('');
    expect(within(consistencySelect()).getByRole('option', { name: 'Profile default (LOCAL_QUORUM)' })).toBeInTheDocument();
    expect(serialSelect()).toHaveValue('');

    await typeQuery(user, 'SELECT * FROM ks.t');
    await execute(user);

    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0]).not.toHaveProperty('consistency');
    expect(sent(api)[0]).not.toHaveProperty('serialConsistency');
    await waitFor(() => expect(report().querySelector('li')).toHaveAttribute('data-status', 'success'));
    expect(within(report()).queryByTitle(/^Ran at/)).not.toBeInTheDocument();
  });

  it('sends the chosen level with every statement of the run and with Next page', async () => {
    const api = routes();
    const { user } = renderWithProviders(<CqlEditor profileName="prod" profileConsistency="LOCAL_QUORUM" />);
    await user.selectOptions(consistencySelect(), 'ONE');
    await typeQuery(user, 'INSERT INTO ks.t (k) VALUES (1); SELECT * FROM ks.t');
    await execute(user);
    await user.click(await screen.findByRole('button', { name: 'Next page' }));

    await waitFor(() => expect(sent(api)).toHaveLength(3));
    expect(sent(api).map((b) => b.consistency)).toEqual(['ONE', 'ONE', 'ONE']);
    expect(sent(api)[2]).toMatchObject({ query: 'SELECT * FROM ks.t', pagingState: 'page-2' });
  });

  it('pages with the level the run started with, even if the choice changed since', async () => {
    const api = routes();
    const { user } = renderWithProviders(<CqlEditor profileName="prod" profileConsistency="LOCAL_QUORUM" />);
    await user.selectOptions(consistencySelect(), 'QUORUM');
    await typeQuery(user, 'SELECT * FROM ks.t');
    await execute(user);
    const next = await screen.findByRole('button', { name: 'Next page' });
    await user.selectOptions(consistencySelect(), 'ALL');
    await user.click(next);

    await waitFor(() => expect(sent(api)).toHaveLength(2));
    expect(sent(api).map((b) => b.consistency)).toEqual(['QUORUM', 'QUORUM']);
  });

  it("shows the level in the report when it differs from the profile's", async () => {
    routes();
    const { user } = renderWithProviders(<CqlEditor profileName="prod" profileConsistency="LOCAL_QUORUM" />);
    await user.selectOptions(consistencySelect(), 'ONE');
    await typeQuery(user, 'SELECT * FROM ks.t');
    await execute(user);

    const badge = await within(report()).findByTitle("Ran at ONE; the profile's level is LOCAL_QUORUM");
    expect(badge).toHaveTextContent('ONE');
  });

  it('sends the serial consistency and shows it for a lightweight transaction', async () => {
    const api = routes();
    const { user } = renderWithProviders(<CqlEditor profileName="prod" profileConsistency="LOCAL_QUORUM" />);
    await user.selectOptions(serialSelect(), 'LOCAL_SERIAL');
    await typeQuery(user, 'INSERT INTO ks.t (k) VALUES (1) IF NOT EXISTS');
    await execute(user);

    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0]).toMatchObject({ serialConsistency: 'LOCAL_SERIAL' });
    expect(sent(api)[0]).not.toHaveProperty('consistency');
    expect(await within(report()).findByText('serial LOCAL_SERIAL')).toBeInTheDocument();
    // At the profile's level: no consistency badge.
    expect(within(report()).queryByTitle(/^Ran at/)).not.toBeInTheDocument();
  });

  it('goes back to the profile default when reset', async () => {
    const api = routes();
    const { user } = renderWithProviders(<CqlEditor profileName="prod" profileConsistency="LOCAL_QUORUM" />);
    await user.selectOptions(consistencySelect(), 'ONE');
    await user.selectOptions(consistencySelect(), 'Profile default (LOCAL_QUORUM)');
    await typeQuery(user, 'SELECT * FROM ks.t');
    await execute(user);

    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0]).not.toHaveProperty('consistency');
    expect(sessionStorage.getItem('kassandra.cqlConsistency')).toBeNull();
  });

  it('is remembered for the tab, and reset when the tab connects to another profile', async () => {
    routes();
    const { user, unmount } = renderWithProviders(
      <CqlEditor profileName="prod" profileConsistency="LOCAL_QUORUM" />,
    );
    await user.selectOptions(consistencySelect(), 'EACH_QUORUM');
    await user.selectOptions(serialSelect(), 'LOCAL_SERIAL');
    unmount();

    // Mounted again in the same tab, connected to the same profile.
    const again = renderWithProviders(<CqlEditor profileName="prod" profileConsistency="LOCAL_QUORUM" />);
    expect(consistencySelect()).toHaveValue('EACH_QUORUM');
    expect(serialSelect()).toHaveValue('LOCAL_SERIAL');

    again.rerender(<CqlEditor profileName="dev" profileConsistency="ONE" />);
    await waitFor(() => expect(consistencySelect()).toHaveValue(''));
    expect(serialSelect()).toHaveValue('');
    expect(within(consistencySelect()).getByRole('option', { name: 'Profile default (ONE)' })).toBeInTheDocument();

    // Back on the first profile, the choice made for it is gone too.
    again.rerender(<CqlEditor profileName="prod" profileConsistency="LOCAL_QUORUM" />);
    expect(consistencySelect()).toHaveValue('');
  });
});

describe('CqlEditor Export', () => {
  it('exports the SELECT that ran, with its parameters and consistency', async () => {
    const downloads = captureDownloads();
    const api = mockApi({
      'POST /api/cql': rows(),
      'POST /api/history': ok(entry),
      'POST /api/cql/export': (req) => {
        const file = streamedFile(
          { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="ks.t-2026-12-14.json"' },
          req.signal,
        );
        file.send('[\n  {\n    "k": 1\n  }\n]');
        file.end();
        return file.response;
      },
    });
    const { user } = renderWithProviders(<CqlEditor profileName="prod" profileConsistency="LOCAL_QUORUM" />);
    await user.selectOptions(screen.getByLabelText('Consistency level'), 'ONE');
    await typeQuery(user, 'USE ks; SELECT * FROM ks.t WHERE k = :k;');
    await user.selectOptions(screen.getByLabelText('Type of :k'), 'int');
    await user.type(screen.getByLabelText('Value of :k'), '7');
    await user.click(screen.getByRole('button', { name: 'Execute Query' }));

    await user.click(await screen.findByRole('button', { name: 'Export' }));
    await user.click(screen.getByRole('radio', { name: 'JSON' }));
    await user.type(screen.getByRole('spinbutton', { name: 'Row limit' }), '10');
    await user.click(screen.getByRole('button', { name: 'Download' }));

    expect(await screen.findByText('Exported 1 row to ks.t-2026-12-14.json')).toBeInTheDocument();
    expect(api.calls('POST /api/cql/export')[0]!.body).toEqual({
      query: 'SELECT * FROM ks.t WHERE k = :k',
      params: { k: { type: 'int', value: '7' } },
      consistency: 'ONE',
      format: 'JSON',
      maxRows: 10,
    });
    expect(downloads.map((d) => d.fileName)).toEqual(['ks.t-2026-12-14.json']);
  });

  it('has no Export before a SELECT returned rows', async () => {
    mockApi({ 'POST /api/cql': rows({ rows: [] }), 'POST /api/history': ok(entry) });
    const { user } = renderWithProviders(<CqlEditor />);
    await typeQuery(user, 'SELECT * FROM ks.t');
    await user.click(screen.getByRole('button', { name: 'Execute Query' }));
    await screen.findByText('Statement executed.');
    expect(screen.queryByRole('button', { name: 'Export' })).not.toBeInTheDocument();
  });
});
