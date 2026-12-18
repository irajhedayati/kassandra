// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { ColumnInfo, KeyspaceObjects, Row, TableSchema } from '@kassandra/shared';
import { mockApi, ok, renderWithProviders, screen, waitFor, within } from '../../../test/index.js';
import { DynamicForm, type UpdateDiff } from '../DynamicForm.js';

vi.mock('@monaco-editor/react', () => import('../../../test/monaco.js'));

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
    col('pair', 'frozen<tuple<int, text>>'),
    col('profile', 'frozen<profile>'),
    col('visits', 'list<frozen<address>>'),
    col('scores', 'map<text, frozen<tuple<int, boolean>>>'),
    col('legacy', 'frozen<location>'),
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
        { name: 'verified', type: 'boolean' },
      ],
      usedBy: [],
      cql: '',
    },
    {
      keyspace: 'shop',
      name: 'profile',
      fields: [
        { name: 'nickname', type: 'text' },
        { name: 'home', type: 'frozen<address>' },
      ],
      usedBy: [],
      cql: '',
    },
  ],
};

const OBJECTS = 'GET /api/schema/keyspaces/shop/objects';

function render(mode: 'insert' | 'update' = 'insert', initial?: Row) {
  const api = mockApi({ [OBJECTS]: ok(objects) });
  const onSubmit = vi.fn<(values: Record<string, string>, diff?: UpdateDiff) => void>();
  const view = renderWithProviders(<DynamicForm schema={schema} mode={mode} initial={initial} onSubmit={onSubmit} />);
  return { api, onSubmit, ...view };
}

const submitted = (onSubmit: ReturnType<typeof render>['onSubmit']) => onSubmit.mock.calls[0]![0];
const json = (text: string | undefined) => JSON.parse(text ?? 'null') as unknown;

describe('UDT and tuple editors', () => {
  it('edits a non-frozen UDT field by field, with each field typed', async () => {
    const { onSubmit, user } = render();
    const street = await screen.findByLabelText('home.street');
    await user.type(street, 'Main St');
    await user.type(screen.getByLabelText('home.zip'), '12345');
    expect(screen.getByLabelText('home.zip')).toHaveAttribute('type', 'number');
    await user.click(screen.getByLabelText('home.verified'));
    await user.click(screen.getByRole('button', { name: 'Insert Record' }));

    expect(json(submitted(onSubmit)['home'])).toEqual({ street: 'Main St', zip: 12345, verified: true });
    // Columns left alone stay unset.
    expect(submitted(onSubmit)['work']).toBe('');
    expect(submitted(onSubmit)['pair']).toBe('');
  });

  it('edits a frozen UDT the same way, with empty fields as null', async () => {
    const { onSubmit, user } = render();
    await user.type(await screen.findByLabelText('work.street'), 'Dock Rd');
    await user.click(screen.getByRole('button', { name: 'Insert Record' }));

    expect(json(submitted(onSubmit)['work'])).toEqual({ street: 'Dock Rd', zip: null, verified: null });
  });

  it('edits a tuple position by position', async () => {
    const { onSubmit, user } = render();
    const pair = await screen.findByRole('group', { name: 'pair' });
    expect(within(pair).getByText('#1')).toBeInTheDocument();
    await user.type(screen.getByLabelText('pair[1]'), '7');
    await user.type(screen.getByLabelText('pair[2]'), "it's");
    await user.click(screen.getByRole('button', { name: 'Insert Record' }));

    expect(json(submitted(onSubmit)['pair'])).toEqual([7, "it's"]);
  });

  it('nests the editor of a UDT inside a UDT', async () => {
    const { onSubmit, user } = render();
    const profile = await screen.findByRole('group', { name: 'profile' });
    expect(within(profile).getByRole('group', { name: 'profile.home' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('profile.nickname'), 'ada');
    await user.type(screen.getByLabelText('profile.home.zip'), '1');
    await user.click(screen.getByRole('button', { name: 'Insert Record' }));

    expect(json(submitted(onSubmit)['profile'])).toEqual({
      nickname: 'ada',
      home: { street: null, zip: 1, verified: null },
    });
  });

  it('edits a list of UDTs item by item', async () => {
    const { onSubmit, user } = render();
    const visits = await screen.findByRole('group', { name: 'visits' });
    expect(within(visits).getByText('No items.')).toBeInTheDocument();
    await user.click(within(visits).getByRole('button', { name: '+ Add item' }));
    await user.click(within(visits).getByRole('button', { name: '+ Add item' }));
    await user.type(screen.getByLabelText('visits[1].street'), 'A');
    await user.type(screen.getByLabelText('visits[2].street'), 'B');
    await user.click(screen.getByRole('button', { name: 'Remove visits[1]' }));
    await user.click(screen.getByRole('button', { name: 'Insert Record' }));

    expect(json(submitted(onSubmit)['visits'])).toEqual([{ street: 'B', zip: null, verified: null }]);
  });

  it('edits a map whose values are tuples entry by entry', async () => {
    const { onSubmit, user } = render();
    const scores = await screen.findByRole('group', { name: 'scores' });
    await user.click(within(scores).getByRole('button', { name: '+ Add entry' }));
    await user.type(screen.getByLabelText('scores key 1'), 'math');
    await user.type(screen.getByLabelText('scores[math][1]'), '9');
    await user.click(screen.getByLabelText('scores[math][2]'));
    await user.click(screen.getByRole('button', { name: 'Insert Record' }));

    expect(json(submitted(onSubmit)['scores'])).toEqual({ math: [9, true] });
  });

  it('fills in every field of an existing row, and reports only the columns changed', async () => {
    const { onSubmit, user } = render('update', {
      id: 1,
      home: { street: 'Main', zip: 1, verified: false },
      work: { street: 'Dock', zip: null, verified: true },
      pair: [7, 'x'],
      profile: { nickname: 'ada', home: { street: 'Elm', zip: 2, verified: null } },
      visits: [{ street: 'A', zip: 3, verified: null }],
      scores: { math: [9, false] },
      legacy: { lat: 1 },
    });

    expect(await screen.findByLabelText('home.street')).toHaveValue('Main');
    expect(screen.getByLabelText('home.zip')).toHaveValue(1);
    expect(screen.getByLabelText('home.verified')).not.toBeChecked();
    expect(screen.getByLabelText('work.verified')).toBeChecked();
    expect(screen.getByLabelText('work.zip')).toHaveValue(null);
    expect(screen.getByLabelText('pair[2]')).toHaveValue('x');
    expect(screen.getByLabelText('profile.home.street')).toHaveValue('Elm');
    expect(screen.getByLabelText('visits[1].zip')).toHaveValue(3);
    expect(screen.getByLabelText('scores key 1')).toHaveValue('math');
    expect(screen.getByLabelText('scores[math][1]')).toHaveValue(9);

    await user.clear(screen.getByLabelText('home.street'));
    await user.type(screen.getByLabelText('home.street'), 'High');
    await user.click(screen.getByRole('button', { name: 'Update Record' }));

    const [values, diff] = onSubmit.mock.calls[0]!;
    expect([...diff!.changedColumns]).toEqual(['home']);
    expect(json(values['home'])).toEqual({ street: 'High', zip: 1, verified: false });
  });

  it("edits a UDT the keyspace doesn't define as JSON", async () => {
    const { onSubmit, user } = render();
    const legacy = await screen.findByLabelText('legacy (frozen<location>)');
    expect(legacy.tagName).toBe('TEXTAREA');
    await user.type(legacy, '{{"lat": 1}');
    await user.click(screen.getByRole('button', { name: 'Insert Record' }));

    expect(json(submitted(onSubmit)['legacy'])).toEqual({ lat: 1 });
  });

  it("falls back to JSON for every UDT when the keyspace's types can't be loaded", async () => {
    mockApi({ [OBJECTS]: { status: 500, body: { ok: false, message: 'boom' } } });
    renderWithProviders(<DynamicForm schema={schema} mode="insert" onSubmit={() => {}} />);

    expect(await screen.findByLabelText('home (address)')).toBeInTheDocument();
    expect(screen.queryByLabelText('home.street')).not.toBeInTheDocument();
    // Tuples need no types.
    expect(screen.getByLabelText('pair[1]')).toBeInTheDocument();
  });

  it("doesn't load the types for a table without UDTs", async () => {
    const api = mockApi({});
    renderWithProviders(
      <DynamicForm
        schema={{ ...schema, columns: [col('id', 'int', 'partition_key', 0), col('pair', 'tuple<int, text>')] }}
        mode="insert"
        onSubmit={() => {}}
      />,
    );
    expect(screen.getByLabelText('pair[1]')).toBeInTheDocument();
    await waitFor(() => expect(api.takeUnexpected()).toEqual([]));
  });

  it('disables every input in a read-only form', async () => {
    mockApi({ [OBJECTS]: ok(objects) });
    renderWithProviders(
      <DynamicForm schema={schema} mode="update" readOnly initial={{ id: 1, visits: [{ street: 'A' }] }} onSubmit={() => {}} />,
    );
    expect(await screen.findByLabelText('home.street')).toBeDisabled();
    expect(screen.getByLabelText('visits[1].street')).toBeDisabled();
    expect(screen.queryByRole('button', { name: '+ Add item' })).not.toBeInTheDocument();
  });
});
