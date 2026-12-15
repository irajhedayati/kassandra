// @vitest-environment jsdom
/**
 * The Export menu: choosing the format and row limit, the rows received while
 * it runs, Cancel (which aborts the request), saving the file under the
 * server's name, and the server refusing or breaking off the export.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  act,
  captureDownloads,
  mockApi,
  renderWithProviders,
  screen,
  streamedFile,
  waitFor,
  type ApiRequest,
  type CapturedDownload,
} from '../test/index.js';
import { ExportMenu } from './ExportMenu.js';
import type { ExportTarget } from '../api/export.js';
import { fileNameOf } from '../api/export.js';

const ROUTE = 'POST /api/data/ks/t/export';
const target: ExportTarget = {
  kind: 'table',
  keyspace: 'ks',
  table: 't',
  request: { columns: ['k', 'v'], filters: [{ column: 'k', operator: 'eq', value: '1' }] },
};
const HEADERS = {
  'content-type': 'application/x-ndjson; charset=utf-8',
  'content-disposition': 'attachment; filename="ks.t-2026-12-14.ndjson"',
};

/** Downloads handed to the browser: file name and content. */
let saved: CapturedDownload[];

beforeEach(() => {
  saved = captureDownloads();
});

/** A route serving a file the test writes chunk by chunk. */
function streamingRoute() {
  let file: ReturnType<typeof streamedFile> | null = null;
  const requests: ApiRequest[] = [];
  const api = mockApi({
    [ROUTE]: (req) => {
      requests.push(req);
      file = streamedFile(HEADERS, req.signal);
      return file.response;
    },
  });
  return {
    api,
    requests,
    file: () => {
      if (!file) throw new Error('no export requested yet');
      return file;
    },
  };
}

const openMenu = async (user: ReturnType<typeof renderWithProviders>['user']) => {
  await user.click(screen.getByRole('button', { name: 'Export' }));
  return screen.getByRole('dialog', { name: 'Export' });
};

describe('ExportMenu', () => {
  it('offers CSV, TSV, JSON and NDJSON, CSV first, and no row limit', async () => {
    mockApi();
    const { user } = renderWithProviders(<ExportMenu target={target} />);

    await openMenu(user);

    expect(screen.getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual([
      'CSV',
      'TSV',
      'JSON',
      'NDJSON',
    ]);
    expect(screen.getByRole('radio', { name: 'CSV' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'NDJSON' })).toHaveAccessibleDescription('One JSON object per line');
    expect(screen.getByRole('spinbutton', { name: 'Row limit' })).toHaveValue(null);
  });

  it('downloads the file with the chosen format and limit, counting the rows as they arrive', async () => {
    const route = streamingRoute();
    const { user } = renderWithProviders(<ExportMenu target={target} />);

    await openMenu(user);
    await user.click(screen.getByRole('radio', { name: 'NDJSON' }));
    await user.type(screen.getByRole('spinbutton', { name: 'Row limit' }), '500');
    await user.click(screen.getByRole('button', { name: 'Download' }));

    expect(route.requests[0]!.body).toEqual({ ...target.request, format: 'NDJSON', maxRows: 500 });
    expect(await screen.findByText('Exporting… 0 rows')).toBeInTheDocument();

    // NDJSON counts a row once its line ends.
    act(() => route.file().send('{"k":1,"v":"a"}\n{"k":1,'));
    expect(await screen.findByText('Exporting… 1 row')).toBeInTheDocument();
    act(() => route.file().send('"v":"b"}\n{"k":1,"v":"c"}\n'));
    expect(await screen.findByText('Exporting… 3 rows')).toBeInTheDocument();
    act(() => route.file().end());

    expect(await screen.findByText('Exported 3 rows to ks.t-2026-12-14.ndjson')).toBeInTheDocument();
    expect(saved).toHaveLength(1);
    expect(saved[0]!.fileName).toBe('ks.t-2026-12-14.ndjson');
    expect(await saved[0]!.blob.text()).toBe('{"k":1,"v":"a"}\n{"k":1,"v":"b"}\n{"k":1,"v":"c"}\n');
    expect(screen.getByRole('button', { name: 'Export' })).toBeEnabled();
  });

  it('sends no limit when the field is empty', async () => {
    const route = streamingRoute();
    const { user } = renderWithProviders(<ExportMenu target={target} />);

    await openMenu(user);
    await user.click(screen.getByRole('button', { name: 'Download' }));

    expect(route.requests[0]!.body).toEqual({ ...target.request, format: 'CSV' });
    act(() => route.file().end());
    expect(await screen.findByText(/^Exported 0 rows/)).toBeInTheDocument();
  });

  it('cancels: aborts the request and saves nothing', async () => {
    const route = streamingRoute();
    const { user } = renderWithProviders(<ExportMenu target={target} />);

    await openMenu(user);
    await user.click(screen.getByRole('button', { name: 'Download' }));
    act(() => route.file().send('k,v\n1,a\n1,b'));
    expect(await screen.findByText('Exporting… 2 rows')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(route.requests[0]!.signal?.aborted).toBe(true);
    expect(await screen.findByText('Export cancelled')).toBeInTheDocument();
    expect(screen.queryByText(/Exporting/)).not.toBeInTheDocument();
    // Let the aborted read settle: still nothing saved.
    await act(async () => {});
    expect(saved).toEqual([]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('cancels a running export when it goes away', async () => {
    const route = streamingRoute();
    const { user, unmount } = renderWithProviders(<ExportMenu target={target} />);

    await openMenu(user);
    await user.click(screen.getByRole('button', { name: 'Download' }));
    await screen.findByText('Exporting… 0 rows');
    unmount();

    expect(route.requests[0]!.signal?.aborted).toBe(true);
  });

  it("shows the server's message when it refuses the export", async () => {
    mockApi({ [ROUTE]: { status: 400, body: { success: false, message: 'Unknown column: nope' } } });
    const { user } = renderWithProviders(<ExportMenu target={target} />);

    await openMenu(user);
    await user.click(screen.getByRole('button', { name: 'Download' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Unknown column: nope');
    expect(saved).toEqual([]);
  });

  it('says how far it got when the download breaks off, and saves nothing', async () => {
    const route = streamingRoute();
    const { user } = renderWithProviders(<ExportMenu target={target} />);

    await openMenu(user);
    await user.click(screen.getByRole('button', { name: 'Download' }));
    act(() => route.file().send('k,v\n1,a'));
    await screen.findByText('Exporting… 1 row');
    act(() => route.file().fail(new TypeError('network error')));

    expect(await screen.findByRole('alert')).toHaveTextContent('Export failed after 1 row: network error');
    expect(saved).toEqual([]);
  });

  it('refuses a row limit that is not a whole number above 0', async () => {
    mockApi();
    const { user } = renderWithProviders(<ExportMenu target={target} />);

    await openMenu(user);
    const limit = screen.getByRole('spinbutton', { name: 'Row limit' });
    await user.type(limit, '0');
    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
    expect(screen.getByText('A whole number above 0')).toBeInTheDocument();

    await user.clear(limit);
    await user.type(limit, '2.5');
    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();

    await user.clear(limit);
    expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled();
  });

  it('closes on Escape and on a click outside', async () => {
    mockApi();
    const { user } = renderWithProviders(
      <div>
        <ExportMenu target={target} />
        <p>elsewhere</p>
      </div>,
    );

    await openMenu(user);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await openMenu(user);
    await user.click(screen.getByText('elsewhere'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('is disabled when asked', () => {
    mockApi();
    renderWithProviders(<ExportMenu target={target} disabled />);
    expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
  });
});

describe('fileNameOf', () => {
  it('reads plain, quoted and RFC 5987 file names', () => {
    expect(fileNameOf('attachment; filename=ks.t-2026-12-14.csv')).toBe('ks.t-2026-12-14.csv');
    expect(fileNameOf('attachment; filename="a \\"b\\".csv"')).toBe('a "b".csv');
    expect(fileNameOf(`attachment; filename="ks.t_.csv"; filename*=UTF-8''ks.t%C3%A9.csv`)).toBe('ks.té.csv');
    expect(fileNameOf('attachment')).toBeNull();
    expect(fileNameOf(null)).toBeNull();
  });
});
