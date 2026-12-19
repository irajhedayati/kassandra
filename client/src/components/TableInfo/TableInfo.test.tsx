// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { IndexInfo, TableSchema, ViewInfo } from '@kassandra/shared';
import { connectionStatus, mockApi, ok, renderWithProviders, screen, within } from '../../test/index.js';
import { useSelection } from '../../state/selection.js';
import { TableInfo } from './TableInfo.js';

vi.mock('@monaco-editor/react', () => import('../../test/monaco.js'));

const col = (name: string, cql_type: string, kind: 'partition_key' | 'clustering' | 'regular' = 'regular', position = -1) => ({
  name,
  cql_type,
  kind,
  position,
  clustering_order: 'ASC' as const,
});

const index = (overrides: Partial<IndexInfo>): IndexInfo => ({
  name: 'i',
  table: 'orders',
  kind: 'COMPOSITES',
  implementation: 'secondary',
  target: 'status',
  column: 'status',
  targetType: null,
  className: null,
  options: {},
  cql: '',
  ...overrides,
});

const view = (name: string, whereClause: string): ViewInfo => ({
  keyspace: 'shop',
  name,
  baseTable: 'orders',
  whereClause,
  includeAllColumns: true,
  columns: [],
  cql: '',
});

const orders = (overrides: Partial<TableSchema> = {}): TableSchema => ({
  keyspace: 'shop',
  table_name: 'orders',
  columns: [
    col('id', 'uuid', 'partition_key', 0),
    col('status', 'text'),
    col('tags', 'set<text>'),
    col('scores', 'map<text, int>'),
    col('notes', 'text'),
  ],
  indexes: [],
  views: [],
  ...overrides,
});

const render = (schema: TableSchema, onBrowse?: (view: string) => void) => {
  mockApi({
    [`GET /api/schema/keyspaces/shop/tables/${schema.table_name}`]: ok(schema),
    [`GET /api/metadata/shop/${schema.table_name}`]: ok({}),
    'GET /api/profiles/status': ok(connectionStatus()),
  });
  return renderWithProviders(<TableInfo keyspace="shop" table={schema.table_name} onBrowse={onBrowse} />);
};

/** The column list's row for `name`. */
const columnRow = (name: string) =>
  screen.getAllByRole('row').find((r) => r.querySelector('td')?.firstChild?.textContent === name)!;

describe('TableInfo indexes and views', () => {
  it('lists the indexes with their kind, target and options, and marks the indexed columns', async () => {
    render(
      orders({
        indexes: [
          index({ name: 'orders_status', implementation: 'sai', kind: 'CUSTOM', className: 'org.apache.cassandra.index.sai.StorageAttachedIndex', options: { case_sensitive: 'false' } }),
          index({ name: 'orders_status_legacy', column: 'status', target: 'status' }),
          index({ name: 'orders_tags', column: 'tags', target: 'values(tags)', targetType: 'values' }),
          index({ name: 'orders_scores', column: 'scores', target: 'entries(scores)', targetType: 'entries', implementation: 'sasi', kind: 'CUSTOM', className: 'org.apache.cassandra.index.sasi.SASIIndex' }),
          index({ name: 'orders_notes', column: 'notes', target: 'notes', implementation: 'custom', kind: 'CUSTOM', className: 'com.example.LuceneIndex', options: { analyzer: 'standard', mode: 'CONTAINS' } }),
        ],
      }),
    );

    const indexes = await screen.findByRole('region', { name: 'Indexes' });
    expect(within(indexes).getByRole('heading')).toHaveTextContent('Indexes (5)');
    expect(within(indexes).getAllByRole('row').slice(1).map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent))).toEqual([
      ['orders_status', 'SAI', 'status', 'case_sensitive = false', 'Drop'],
      ['orders_status_legacy', 'Secondary', 'status', '—', 'Drop'],
      ['orders_tags', 'Secondary', 'tagsVALUES', '—', 'Drop'],
      ['orders_scores', 'SASI', 'scoresENTRIES', '—', 'Drop'],
      ['orders_notes', 'CustomLuceneIndex', 'notes', 'analyzer = standardmode = CONTAINS', 'Drop'],
    ]);
    expect(within(indexes).getByText('LuceneIndex')).toHaveAttribute('title', 'com.example.LuceneIndex');

    expect(within(columnRow('status')).getByText('indexed')).toHaveAttribute(
      'title',
      'Indexed by orders_status (SAI), orders_status_legacy (Secondary)',
    );
    expect(within(columnRow('tags')).getByText('indexed')).toBeInTheDocument();
    expect(within(columnRow('id')).queryByText('indexed')).not.toBeInTheDocument();
  });

  it('lists the views built on the table, each opening in the data browser', async () => {
    const onBrowse = vi.fn();
    const { user } = render(
      orders({
        views: [view('orders_by_status', 'status IS NOT NULL AND id IS NOT NULL'), view('orders_by_tag', '')],
      }),
      onBrowse,
    );

    const views = await screen.findByRole('region', { name: 'Materialized views' });
    expect(within(views).getByRole('heading')).toHaveTextContent('Materialized views (2)');
    expect(within(views).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'orders_by_statusWHERE status IS NOT NULL AND id IS NOT NULL',
      'orders_by_tag',
    ]);

    await user.click(within(views).getByRole('button', { name: 'orders_by_status' }));
    expect(onBrowse).toHaveBeenCalledWith('orders_by_status');
  });

  it('selects the view when no onBrowse is given', async () => {
    useSelection.setState({ keyspace: 'shop', table: 'orders' });
    const { user } = render(orders({ views: [view('orders_by_status', '')] }));

    await user.click(await screen.findByRole('button', { name: 'orders_by_status' }));
    expect(useSelection.getState().table).toBe('orders_by_status');
  });

  it('says so for a table with neither, and marks no column', async () => {
    render(orders());

    const indexes = await screen.findByRole('region', { name: 'Indexes' });
    expect(indexes).toHaveTextContent('Indexes (0)Create indexThis table has no secondary indexes.');
    expect(screen.getByRole('region', { name: 'Materialized views' })).toHaveTextContent(
      'Materialized views (0)No materialized views are built on this table.',
    );
    expect(screen.queryByText('indexed')).not.toBeInTheDocument();
  });

  it('has neither section for a materialized view', async () => {
    render(
      orders({
        table_name: 'orders_by_status',
        view: { ...view('orders_by_status', 'status IS NOT NULL'), baseTable: 'orders' },
      }),
    );

    expect(await screen.findByRole('region', { name: 'View definition' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Indexes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Materialized views' })).not.toBeInTheDocument();
  });
});
