// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { CqlExecRequest, QueryTrace, TraceLookup } from '@kassandra/shared';
import {
  apiError,
  mockApi,
  ok,
  queryResult,
  renderWithProviders,
  screen,
  waitFor,
  within,
  type ApiRequest,
} from '../../test/index.js';
import { traceToText } from '../../utils/trace.js';
import { CqlEditor } from './CqlEditor.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

const traceOf = (id: string, overrides: Partial<QueryTrace> = {}): QueryTrace => ({
  id,
  coordinator: '10.0.0.1',
  requestType: 'Execute CQL3 query',
  parameters: { query: 'SELECT * FROM ks.t', consistency_level: 'LOCAL_QUORUM' },
  startedAt: '2026-12-15T10:00:00.000Z',
  durationMicros: 1834,
  clientAddress: '10.0.0.9',
  events: [
    { id: 'e2', source: '10.0.0.2', thread: 'ReadStage-2', elapsedMicros: 640, activity: 'Read 1 live rows' },
    { id: 'e1', source: '10.0.0.1', thread: 'Native-Transport-Requests-1', elapsedMicros: 120, activity: 'Parsing' },
    { id: 'e3', source: '10.0.0.1', thread: 'Native-Transport-Requests-1', elapsedMicros: 200, activity: 'Done' },
  ],
  ...overrides,
});

const ready = (trace: QueryTrace): TraceLookup => ({ ready: true, trace });

/**
 * Replies like the server: a trace ID per statement when asked for tracing
 * (`ID(1)`, `ID(2)`, ... in request order); SELECTs have a second page.
 */
function routes(traces: Record<string, (req: ApiRequest) => ReturnType<typeof ok>> = {}) {
  let n = 0;
  return mockApi({
    'POST /api/cql': (req) => {
      const body = req.body as CqlExecRequest;
      const select = body.query.startsWith('SELECT');
      return queryResult({
        success: true,
        rows: select ? [{ k: 1 }] : [],
        pagingState: select && !body.pagingState ? 'page-2' : null,
        hasMorePages: select && !body.pagingState,
        ...(body.trace ? { traceId: ID(++n) } : {}),
      });
    },
    'POST /api/history': ok({ id: 'h1', profile: 'prod' }),
    ...Object.fromEntries(Object.entries(traces).map(([id, reply]) => [`GET /api/cql/traces/${id}`, reply])),
  });
}

const sent = (api: ReturnType<typeof mockApi>) => api.calls('POST /api/cql').map((c) => c.body as CqlExecRequest);
const toggle = () => screen.getByRole('switch', { name: 'Enable Tracing' });
const report = () => screen.getByTestId('cql-report');
const view = () => screen.getByRole('region', { name: /^Trace of/ });

async function run(user: ReturnType<typeof renderWithProviders>['user'], text: string) {
  await user.type(screen.getByLabelText('Code editor'), text);
  await user.click(screen.getByRole('button', { name: 'Execute Query' }));
}

describe('CqlEditor tracing', () => {
  it('is off by default: nothing is traced and there is no trace view', async () => {
    const api = routes();
    const { user } = renderWithProviders(<CqlEditor profileName="prod" />);
    expect(toggle()).toHaveAttribute('aria-checked', 'false');

    await run(user, 'SELECT * FROM ks.t');

    await waitFor(() => expect(report().querySelector('li')).toHaveAttribute('data-status', 'success'));
    expect(sent(api)[0]).not.toHaveProperty('trace');
    expect(within(report()).queryByRole('button', { name: /^Trace of/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /^Trace of/ })).not.toBeInTheDocument();
  });

  it('traces every statement of the run, links each, and shows the last one', async () => {
    const api = routes({ [ID(1)]: () => ok(ready(traceOf(ID(1)))), [ID(2)]: () => ok(ready(traceOf(ID(2)))) });
    const { user } = renderWithProviders(<CqlEditor profileName="prod" />);
    await user.click(toggle());
    expect(toggle()).toHaveAttribute('aria-checked', 'true');

    await run(user, 'INSERT INTO ks.t (k) VALUES (1); SELECT * FROM ks.t');

    await waitFor(() => expect(sent(api)).toHaveLength(2));
    expect(sent(api).map((b) => b.trace)).toEqual([true, true]);
    const first = await within(report()).findByRole('button', { name: 'Trace of #1 INSERT' });
    const second = within(report()).getByRole('button', { name: 'Trace of #2 SELECT' });
    expect(second).toHaveAttribute('aria-pressed', 'true');
    expect(await within(view()).findByText('Read 1 live rows')).toBeInTheDocument();
    expect(view()).toHaveAccessibleName('Trace of #2 SELECT');
    expect(api.calls(`GET /api/cql/traces/${ID(2)}`)).toHaveLength(1);

    await user.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(view()).toHaveAccessibleName('Trace of #1 INSERT');
    await waitFor(() => expect(api.calls(`GET /api/cql/traces/${ID(1)}`)).toHaveLength(1));

    // Back to the second: already loaded, not asked for again.
    await user.click(second);
    expect(await within(view()).findByText('Read 1 live rows')).toBeInTheDocument();
    expect(api.calls(`GET /api/cql/traces/${ID(2)}`)).toHaveLength(1);
  });

  it('shows the coordinator, total duration and the events grouped by node, the coordinator first', async () => {
    routes({ [ID(1)]: () => ok(ready(traceOf(ID(1)))) });
    const { user } = renderWithProviders(<CqlEditor profileName="prod" />);
    await user.click(toggle());
    await run(user, 'SELECT * FROM ks.t');

    const trace = await screen.findByRole('region', { name: 'Trace of #1 SELECT' });
    await within(trace).findByText('Parsing');
    expect(within(trace).getByText('Coordinator').nextSibling).toHaveTextContent('10.0.0.1');
    expect(within(trace).getByText('Duration').nextSibling).toHaveTextContent('1.83 ms');
    const groups = within(trace).getAllByRole('rowgroup', { name: /^Events on/ });
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Events on 10.0.0.1', 'Events on 10.0.0.2']);
    expect(within(groups[0]!).getByText('(coordinator)')).toBeInTheDocument();
    const rows = within(groups[0]!).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      '120 µs+120 µsParsingNative-Transport-Requests-1',
      '200 µs+80 µsDoneNative-Transport-Requests-1',
    ]);
    // 640 µs of a 1.83 ms trace stands out; 120 µs and 80 µs don't.
    const replica = within(groups[1]!).getByText('Read 1 live rows').closest('tr')!;
    expect(replica).toHaveAttribute('data-slow', 'true');
    expect(rows.every((r) => !r.hasAttribute('data-slow'))).toBe(true);
  });

  it('says when the trace is not ready yet, and Retry fetches it again', async () => {
    let attempts = 0;
    const api = routes({
      [ID(1)]: () =>
        ++attempts === 1
          ? ok<TraceLookup>({ ready: false, message: 'Trace not ready yet: Cassandra is still writing it.' })
          : ok(ready(traceOf(ID(1)))),
    });
    const { user } = renderWithProviders(<CqlEditor profileName="prod" />);
    await user.click(toggle());
    await run(user, 'SELECT * FROM ks.t');

    expect(await within(view()).findByText(/^Trace not ready yet/)).toBeInTheDocument();
    await user.click(within(view()).getByRole('button', { name: 'Retry' }));

    expect(await within(view()).findByText('Parsing')).toBeInTheDocument();
    expect(within(view()).queryByText(/^Trace not ready yet/)).not.toBeInTheDocument();
    expect(api.calls(`GET /api/cql/traces/${ID(1)}`)).toHaveLength(2);
  });

  it('shows the error for a trace the server does not have', async () => {
    routes({ [ID(1)]: () => apiError(`No trace ${ID(1)}: unknown ID`, 404) });
    const { user } = renderWithProviders(<CqlEditor profileName="prod" />);
    await user.click(toggle());
    await run(user, 'SELECT * FROM ks.t');

    expect(await within(view()).findByText(`No trace ${ID(1)}: unknown ID`)).toBeInTheDocument();
  });

  it('copies the trace as text', async () => {
    routes({ [ID(1)]: () => ok(ready(traceOf(ID(1)))) });
    const { user } = renderWithProviders(<CqlEditor profileName="prod" />);
    await user.click(toggle());
    await run(user, 'SELECT * FROM ks.t');

    await user.click(await within(view()).findByRole('button', { name: 'Copy as text' }));

    expect(await within(view()).findByText('Copied')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe(traceToText(traceOf(ID(1))));
  });

  it('traces Next page too and shows the new page’s trace', async () => {
    const api = routes({ [ID(1)]: () => ok(ready(traceOf(ID(1)))), [ID(2)]: () => ok(ready(traceOf(ID(2), { durationMicros: 9000 }))) });
    const { user } = renderWithProviders(<CqlEditor profileName="prod" />);
    await user.click(toggle());
    await run(user, 'SELECT * FROM ks.t');
    await within(await screen.findByRole('region', { name: 'Trace of #1 SELECT' })).findByText('1.83 ms');

    await user.click(screen.getByRole('button', { name: 'Next page' }));

    await waitFor(() => expect(sent(api)).toHaveLength(2));
    expect(sent(api)[1]).toMatchObject({ pagingState: 'page-2', trace: true });
    expect(await within(view()).findByText('9.00 ms')).toBeInTheDocument();
  });

  it('closes the trace view, and the link opens it again', async () => {
    routes({ [ID(1)]: () => ok(ready(traceOf(ID(1)))) });
    const { user } = renderWithProviders(<CqlEditor profileName="prod" />);
    await user.click(toggle());
    await run(user, 'SELECT * FROM ks.t');
    await within(view()).findByText('Parsing');

    await user.click(within(view()).getByRole('button', { name: 'Close trace' }));
    expect(screen.queryByRole('region', { name: /^Trace of/ })).not.toBeInTheDocument();
    const link = within(report()).getByRole('button', { name: 'Trace of #1 SELECT' });
    expect(link).toHaveAttribute('aria-pressed', 'false');

    await user.click(link);
    expect(await within(view()).findByText('Parsing')).toBeInTheDocument();
  });

  it('starts a new run without the previous trace, and the toggle off in a new editor', async () => {
    const api = routes({ [ID(1)]: () => ok(ready(traceOf(ID(1)))) });
    const { user, unmount } = renderWithProviders(<CqlEditor profileName="prod" />);
    await user.click(toggle());
    await run(user, 'SELECT * FROM ks.t');
    await within(view()).findByText('Parsing');

    await user.click(toggle());
    await user.click(screen.getByRole('button', { name: 'Execute Query' }));
    await waitFor(() => expect(sent(api)).toHaveLength(2));
    expect(sent(api)[1]).not.toHaveProperty('trace');
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Trace of/ })).not.toBeInTheDocument());
    expect(within(report()).queryByRole('button', { name: /^Trace of/ })).not.toBeInTheDocument();

    await user.click(toggle());
    unmount();
    renderWithProviders(<CqlEditor profileName="prod" />);
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
  });
});
