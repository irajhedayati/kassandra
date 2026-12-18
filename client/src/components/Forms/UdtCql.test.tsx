// @vitest-environment jsdom
/**
 * UDT and tuple columns end to end: the CQL the insert and update forms hand
 * to the editor, and how the grid shows their values.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ColumnInfo, KeyspaceObjects, Row, TableSchema } from '@kassandra/shared';
import { connectionStatus, mockApi, ok, queryResult, renderWithProviders, screen, waitFor, within } from '../../test/index.js';
import { useCqlDraft } from '../../state/cqlDraft.js';
import { DataGrid } from '../DataGrid/DataGrid.js';
import { InsertForm } from './InsertForm.js';
import { UpdateForm } from './UpdateForm.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const col = (name: string, cql_type: string, kind: ColumnInfo['kind'] = 'regular', position = -1): ColumnInfo => ({
  name,
  cql_type,
  kind,
  position,
  clustering_order: 'ASC',
});

const schema: TableSchema = {
  keyspace: 'shop',
  table_name: 'customers',
  columns: [
    col('id', 'int', 'partition_key', 0),
    col('home', 'address'),
    col('work', 'frozen<address>'),
    col('pair', 'tuple<int, text>'),
    col('scores', 'map<text, frozen<tuple<int, boolean>>>'),
  ],
};

const objects: KeyspaceObjects = {
  replication: {},
  durableWrites: true,
  views: [],
  functions: [],
  aggregates: [],
  types: [
    {
      keyspace: 'shop',
      name: 'address',
      fields: [
        { name: 'street', type: 'text' },
        { name: 'zip', type: 'int' },
      ],
      usedBy: [],
      cql: '',
    },
  ],
};

const routes = () => ({
  'GET /api/schema/keyspaces/shop/tables/customers': ok(schema),
  'GET /api/metadata/shop/customers': ok({}),
  'GET /api/schema/keyspaces/shop/objects': ok(objects),
});

const generated = () => useCqlDraft.getState().pending?.text;

const row: Row = {
  id: 1,
  home: { street: 'Main', zip: 1 },
  work: { street: 'Dock', zip: 2 },
  pair: [7, 'x'],
  scores: { math: [9, false] },
};

describe('CQL from the forms', () => {
  it('inserts UDT and tuple values as CQL literals', async () => {
    mockApi(routes());
    const { user } = renderWithProviders(<InsertForm keyspace="shop" table="customers" />);
    await user.type(await screen.findByLabelText(/^id/), '1');
    await user.type(screen.getByLabelText('home.street'), "O'Hare");
    await user.type(screen.getByLabelText('home.zip'), '60666');
    await user.type(screen.getByLabelText('pair[1]'), '3');
    await user.type(screen.getByLabelText('pair[2]'), 'a');
    await user.click(screen.getByRole('button', { name: 'Generate CQL' }));

    expect(generated()).toBe(
      "INSERT INTO shop.customers (id, home, pair)\nVALUES (1, {street: 'O''Hare', zip: 60666}, (3, 'a'));",
    );
  });

  it('updates only the changed fields of a non-frozen UDT', async () => {
    mockApi(routes());
    const { user } = renderWithProviders(<UpdateForm keyspace="shop" table="customers" initial={row} />);
    await user.clear(await screen.findByLabelText('home.street'));
    await user.type(screen.getByLabelText('home.street'), 'High');
    await user.click(screen.getByRole('button', { name: 'Generate CQL' }));

    expect(generated()).toBe("UPDATE shop.customers\nSET home.street = 'High'\nWHERE id = 1;");
  });

  it('replaces a frozen UDT and a tuple whole', async () => {
    mockApi(routes());
    const { user } = renderWithProviders(<UpdateForm keyspace="shop" table="customers" initial={row} />);
    await user.clear(await screen.findByLabelText('work.zip'));
    await user.type(screen.getByLabelText('work.zip'), '3');
    await user.clear(screen.getByLabelText('pair[2]'));
    await user.type(screen.getByLabelText('pair[2]'), 'y');
    await user.click(screen.getByRole('button', { name: 'Generate CQL' }));

    expect(generated()).toBe("UPDATE shop.customers\nSET work = {street: 'Dock', zip: 3}, pair = (7, 'y')\nWHERE id = 1;");
  });

  it('merges a changed map entry whose value is a tuple, typed', async () => {
    mockApi(routes());
    const { user } = renderWithProviders(<UpdateForm keyspace="shop" table="customers" initial={row} />);
    await user.click(await screen.findByLabelText('scores[math][2]'));
    await user.click(screen.getByRole('button', { name: 'Generate CQL' }));

    expect(generated()).toBe("UPDATE shop.customers\nSET scores = scores + {'math': (9, true)}\nWHERE id = 1;");
  });

  it('says nothing changed when a UDT field is changed back', async () => {
    mockApi(routes());
    useCqlDraft.setState({ pending: null });
    const { user } = renderWithProviders(<UpdateForm keyspace="shop" table="customers" initial={row} />);
    await user.type(await screen.findByLabelText('home.street'), 'x');
    await user.type(screen.getByLabelText('home.street'), '{Backspace}');
    await user.click(screen.getByRole('button', { name: 'Generate CQL' }));

    expect(await screen.findByText('No columns changed.')).toBeInTheDocument();
    expect(generated()).toBeUndefined();
  });
});

describe('UDT and tuple cells in the grid', () => {
  it('shows UDTs as {field: value} and tuples as (a, b)', async () => {
    mockApi({
      ...routes(),
      'GET /api/profiles/status': ok(connectionStatus()),
      'POST /api/data/shop/customers/rows': queryResult({
        success: true,
        rows: [{ id: 1, home: { street: "O'Hare", zip: null }, work: null, pair: [7, 'x'], scores: { math: [9, false] } }],
        pagingState: null,
        hasMorePages: false,
      }),
    });
    renderWithProviders(<DataGrid keyspace="shop" table="customers" />);

    const cells = await waitFor(() => {
      const r = screen.getAllByRole('row').find((tr) => within(tr).queryByText("{street: 'O''Hare', zip: null}"));
      if (!r) throw new Error('row not rendered yet');
      return within(r).getAllByRole('cell').map((td) => td.textContent);
    });
    expect(cells).toEqual(expect.arrayContaining(["{street: 'O''Hare', zip: null}", 'null', "(7, 'x')", "{'math': (9, false)}"]));
  });
});
