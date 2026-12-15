// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { PaginatedReadRequest, QueryResult, TableSchema } from '@kassandra/shared';
import {
  captureDownloads,
  connectionStatus,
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
import { ttlWritetimeStorageKey } from '../../state/ttlWritetime.js';
import { DataGrid } from './DataGrid.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const schema: TableSchema = {
  keyspace: 'ks',
  table_name: 't',
  columns: [
    { name: 'k', cql_type: 'int', kind: 'partition_key', position: 0, clustering_order: 'ASC' },
    { name: 'c', cql_type: 'int', kind: 'clustering', position: 0, clustering_order: 'ASC' },
    { name: 'tags', cql_type: 'set<text>', kind: 'regular', position: -1, clustering_order: 'ASC' },
    { name: 'v', cql_type: 'text', kind: 'regular', position: -1, clustering_order: 'ASC' },
  ],
};

// Built from local time parts, so the expectations hold in any time zone.
const written = new Date(2026, 11, 7, 14, 3, 5, 123);
const micros = String(BigInt(written.getTime()) * 1000n + 456n);
const shown = '2026-12-07 14:03:05.123';

const ROWS = 'POST /api/data/ks/t/rows';

/** Two pages of one row each; meta only when the request asks for it. */
function rowsHandler(req: ApiRequest) {
  const body = req.body as PaginatedReadRequest;
  const second = body.pagingState === 'page-2';
  const result: QueryResult = {
    success: true,
    rows: [{ k: 1, c: second ? 2 : 1, tags: ['x'], v: second ? 'b' : 'a' }],
    pagingState: second ? null : 'page-2',
    hasMorePages: !second,
    ...(body.withTtlWritetime ? { meta: [{ v: { ttl: 8049, writetime: micros } }] } : {}),
  };
  return queryResult(result);
}

function mockRoutes(tableSchema: TableSchema = schema) {
  return mockApi({
    'GET /api/profiles/status': ok(connectionStatus()),
    'GET /api/schema/keyspaces/ks/tables/t': ok(tableSchema),
    'GET /api/metadata/ks/t': ok({}),
    [ROWS]: rowsHandler,
  });
}

const toggle = () => screen.getByRole('checkbox', { name: 'TTL / write time' });
const lastRead = (api: ReturnType<typeof mockApi>) => api.calls(ROWS).at(-1)!.body as PaginatedReadRequest;

describe('DataGrid TTL / write time', () => {
  it('is off by default and reads rows without it', async () => {
    const api = mockRoutes();
    renderWithProviders(<DataGrid keyspace="ks" table="t" />);

    expect(await screen.findByText('a')).toBeInTheDocument();
    expect(toggle()).not.toBeChecked();
    expect(lastRead(api)).not.toHaveProperty('withTtlWritetime');
    expect(screen.queryByText(/TTL 2h 14m/)).not.toBeInTheDocument();
  });

  it('refetches only the current page when turned on, and shows the values under eligible cells', async () => {
    const api = mockRoutes();
    const { user } = renderWithProviders(<DataGrid keyspace="ks" table="t" />);
    await screen.findByText('a');
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    await screen.findByText('b');

    await user.click(toggle());

    const line = await screen.findByText(`${shown} · TTL 2h 14m`);
    expect(line).toHaveAttribute('title', `Write time: ${shown} (${micros} µs since the epoch)\nTTL: 2h 14m (8049 s)`);
    expect(api.calls(ROWS)).toHaveLength(3);
    expect(lastRead(api)).toMatchObject({ pagingState: 'page-2', withTtlWritetime: true });
    // Still on page 2: Reset goes back to the first page.
    expect(screen.getByRole('button', { name: 'Reset' })).toBeEnabled();
    expect(screen.getByText('b')).toBeInTheDocument();
  });

  it('is remembered per table', async () => {
    mockRoutes();
    const { user } = renderWithProviders(<DataGrid keyspace="ks" table="t" />);
    await screen.findByText('a');
    await user.click(toggle());
    expect(localStorage.getItem(ttlWritetimeStorageKey('ks', 't'))).toBe('on');
    expect(localStorage.getItem(ttlWritetimeStorageKey('ks', 'other'))).toBeNull();

    await user.click(toggle());
    expect(localStorage.getItem(ttlWritetimeStorageKey('ks', 't'))).toBeNull();
  });

  it('starts on for a table it was turned on for', async () => {
    localStorage.setItem(ttlWritetimeStorageKey('ks', 't'), 'on');
    const api = mockRoutes();
    renderWithProviders(<DataGrid keyspace="ks" table="t" />);

    expect(await screen.findByText(`${shown} · TTL 2h 14m`)).toBeInTheDocument();
    expect(toggle()).toBeChecked();
    expect(api.calls(ROWS)).toHaveLength(1);
    expect(lastRead(api).withTtlWritetime).toBe(true);
  });

  it('lists them for every column in the row details', async () => {
    localStorage.setItem(ttlWritetimeStorageKey('ks', 't'), 'on');
    mockRoutes();
    const { user } = renderWithProviders(<DataGrid keyspace="ks" table="t" />);
    await user.click(await screen.findByText('a'));

    const section = screen.getByRole('region', { name: 'TTL and write time' });
    const rowOf = (column: string) =>
      within(section).getByRole('cell', { name: column }).closest('tr') as HTMLElement;
    expect(within(rowOf('v')).getByText(shown)).toBeInTheDocument();
    expect(within(rowOf('v')).getByText('2h 14m')).toBeInTheDocument();
    for (const column of ['k', 'c', 'tags']) {
      expect(within(rowOf(column)).getByText('n/a')).toBeInTheDocument();
    }
  });

  it('adds <column>.ttl and <column>.writetime to the copied rows', async () => {
    localStorage.setItem(ttlWritetimeStorageKey('ks', 't'), 'on');
    mockRoutes();
    const { user } = renderWithProviders(<DataGrid keyspace="ks" table="t" />);
    await screen.findByText(`${shown} · TTL 2h 14m`);

    await user.click(screen.getByRole('button', { name: 'CSV' }));
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(
        ['k,c,tags,v,v.ttl,v.writetime', `1,1,"[""x""]",a,8049,${micros}`].join('\n'),
      ),
    );

    await user.click(screen.getByRole('button', { name: 'JSON' }));
    await waitFor(async () =>
      expect(JSON.parse(await navigator.clipboard.readText())).toEqual([
        { k: 1, c: 1, tags: ['x'], v: 'a', 'v.ttl': 8049, 'v.writetime': micros },
      ]),
    );

    await user.click(screen.getByRole('button', { name: 'MD' }));
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(
        [
          '| k | c | tags | v | v.ttl | v.writetime |',
          '| --- | --- | --- | --- | --- | --- |',
          `| 1 | 1 | ["x"] | a | 8049 | ${micros} |`,
        ].join('\n'),
      ),
    );

    await user.click(screen.getByRole('button', { name: 'TSV' }));
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(
        ['k\tc\ttags\tv\tv.ttl\tv.writetime', `1\t1\t["x"]\ta\t8049\t${micros}`].join('\n'),
      ),
    );
  });

  it('copies only the columns while it is off', async () => {
    mockRoutes();
    const { user } = renderWithProviders(<DataGrid keyspace="ks" table="t" />);
    await screen.findByText('a');

    await user.click(screen.getByRole('button', { name: 'CSV' }));
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(['k,c,tags,v', '1,1,"[""x""]",a'].join('\n')),
    );
  });

  it('is disabled, and not requested, for a table without eligible columns', async () => {
    localStorage.setItem(ttlWritetimeStorageKey('ks', 't'), 'on');
    const api = mockRoutes({ ...schema, columns: schema.columns.filter((c) => c.name !== 'v') });
    renderWithProviders(<DataGrid keyspace="ks" table="t" />);

    await screen.findAllByText('1', { selector: 'td' });
    expect(toggle()).toBeDisabled();
    expect(toggle()).not.toBeChecked();
    expect(lastRead(api)).not.toHaveProperty('withTtlWritetime');
  });
});

describe('DataGrid Export', () => {
  it('exports every page with the applied filters, the shown columns and TTL / write time', async () => {
    localStorage.setItem(ttlWritetimeStorageKey('ks', 't'), 'on');
    const downloads = captureDownloads();
    const api = mockApi({
      'GET /api/profiles/status': ok(connectionStatus()),
      'GET /api/schema/keyspaces/ks/tables/t': ok(schema),
      'GET /api/metadata/ks/t': ok({ tags: { hide: true } }),
      [ROWS]: rowsHandler,
      'POST /api/data/ks/t/export': (req) => {
        const file = streamedFile(
          { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename=ks.t-2026-12-14.csv' },
          req.signal,
        );
        file.send('k,c,v,v.ttl,v.writetime\n1,1,a,8049,1');
        file.end();
        return file.response;
      },
    });
    const { user } = renderWithProviders(<DataGrid keyspace="ks" table="t" />);
    await screen.findByText('a');
    await user.type(screen.getByPlaceholderText('Filter by k…'), '1');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(lastRead(api).filters).toHaveLength(1));

    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(screen.getByRole('button', { name: 'Download' }));

    expect(await screen.findByText('Exported 1 row to ks.t-2026-12-14.csv')).toBeInTheDocument();
    expect(api.calls('POST /api/data/ks/t/export')[0]!.body).toEqual({
      columns: ['k', 'c', 'v'],
      filters: [{ column: 'k', operator: 'eq', value: '1' }],
      withTtlWritetime: true,
      format: 'CSV',
    });
    expect(downloads.map((d) => d.fileName)).toEqual(['ks.t-2026-12-14.csv']);
  });
});
