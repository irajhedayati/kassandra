/**
 * Table info panel: schema readout (column name, type, key kind, hide,
 * map-schema editor for map columns). A table's indexed columns are marked,
 * and its indexes and the materialized views built on it are listed after the
 * columns (a view opens in the data browser through `onBrowse`). For a
 * materialized view it shows the base table (a link that selects it) and the
 * view's WHERE clause instead. Alter table opens AlterTableDialog, and
 * Truncate / Drop table the typed-confirmation DestructiveSchemaDialog, except
 * for read-only profiles, views and system keyspaces (which the server refuses).
 *
 * Edits are held in local draft state and only persisted when the user
 * clicks Save; Cancel discards them and reverts to the last saved metadata.
 *
 * Owned by the metadata/info lane.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ColumnInfo,
  ColumnMetadata,
  IndexInfo,
  MapSchemaEntry,
  TableSchema,
} from '@kassandra/shared';
import { isSystemKeyspace, isTextLikeOrTextList, primitiveListElementType, rootCqlType } from '@kassandra/shared';
import { apiGet } from '../../api/client.js';
import {
  getMetadata,
  importMetadata,
  setColumnMetadata as apiSetColumnMetadata,
} from '../../api/metadata.js';
import { MapSchemaEditor } from '../Dialogs/MapSchemaEditor.js';
import { ImportSchemaDialog } from '../Dialogs/ImportSchemaDialog.js';
import { ShowCqlDialog } from '../Dialogs/ShowCqlDialog.js';
import { AlterTableDialog } from '../Dialogs/AlterTableDialog.js';
import { DestructiveSchemaDialog } from '../Dialogs/DestructiveSchemaDialog.js';
import { useConnectionStatus } from '../../state/connection.js';
import { OptionDropdown, type DropdownOption } from '../OptionDropdown.js';
import { useSelection } from '../../state/selection.js';
import { DropIndexDialog, IndexedMarker, TableIndexes, TableViews, indexedColumns } from './IndexesAndViews.js';
import { CreateIndexDialog } from '../Dialogs/CreateIndexDialog.js';

interface Props {
  keyspace: string;
  table: string;
  /** Opens a materialized view of the table in the data browser; selecting it is the fallback. */
  onBrowse?: (view: string) => void;
}

interface MapEditorTarget {
  column: string;
  current: MapSchemaEntry[];
}

const DISPLAY_TYPE_OPTIONS: DropdownOption<string>[] = [
  { value: 'text', label: 'text', helperText: 'Plain text' },
  { value: 'JSON', label: 'JSON', helperText: 'Shown and edited as formatted JSON' },
  { value: 'enum', label: 'enum', helperText: 'Pick from a fixed list of values' },
];

function keyKindLabel(col: ColumnInfo): string {
  if (col.kind === 'partition_key') return 'Partition Key';
  if (col.kind === 'clustering') return `Clustering Key (${col.clustering_order})`;
  return '-';
}

function sortColumns(columns: ColumnInfo[]): ColumnInfo[] {
  const partition = columns
    .filter((c) => c.kind === 'partition_key')
    .slice()
    .sort((a, b) => a.position - b.position);
  const clustering = columns
    .filter((c) => c.kind === 'clustering')
    .slice()
    .sort((a, b) => a.position - b.position);
  const regular = columns.filter(
    (c) => c.kind !== 'partition_key' && c.kind !== 'clustering',
  );
  return [...partition, ...clustering, ...regular];
}

function enumValuesToText(values: string[] | undefined): string {
  return (values ?? []).join(', ');
}

function parseEnumValuesText(text: string): string[] {
  return text
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v !== '');
}

export function TableInfo({ keyspace, table, onBrowse }: Props) {
  const queryClient = useQueryClient();
  const setTable = useSelection((s) => s.setTable);
  const [mapEditor, setMapEditor] = useState<MapEditorTarget | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [cqlOpen, setCqlOpen] = useState(false);
  const [alterOpen, setAlterOpen] = useState(false);
  const [destructive, setDestructive] = useState<'truncate_table' | 'drop_table' | null>(null);
  const [createIndexOpen, setCreateIndexOpen] = useState(false);
  const [dropping, setDropping] = useState<IndexInfo | null>(null);
  const readOnly = !!useConnectionStatus().data?.readOnly;
  const [enumDrafts, setEnumDrafts] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Record<string, ColumnMetadata>>({});
  const draftKeyRef = useRef<string | null>(null);

  const schemaQuery = useQuery<TableSchema>({
    queryKey: ['schema', keyspace, table],
    queryFn: () =>
      apiGet<TableSchema>(
        `/api/schema/keyspaces/${encodeURIComponent(keyspace)}/tables/${encodeURIComponent(table)}`,
      ),
  });

  const metadataQuery = useQuery<Record<string, ColumnMetadata>>({
    queryKey: ['metadata', keyspace, table],
    queryFn: () => getMetadata(keyspace, table),
  });

  const metadata = useMemo(() => metadataQuery.data ?? {}, [metadataQuery.data]);

  // Seed the draft from the server once per table; further server refetches
  // must not clobber in-progress local edits.
  useEffect(() => {
    const key = `${keyspace}.${table}`;
    if (metadataQuery.data && draftKeyRef.current !== key) {
      setDraft(metadataQuery.data);
      draftKeyRef.current = key;
      setEnumDrafts({});
    }
  }, [keyspace, table, metadataQuery.data]);

  const saveMutation = useMutation({
    mutationFn: async (entries: { column: string; metadata: ColumnMetadata }[]) => {
      await Promise.all(
        entries.map((e) => apiSetColumnMetadata(keyspace, table, e.column, e.metadata)),
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['metadata', keyspace, table] });
    },
  });

  const mapSchemaMutation = useMutation({
    mutationFn: (args: { column: string; metadata: ColumnMetadata }) =>
      apiSetColumnMetadata(keyspace, table, args.column, args.metadata),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['metadata', keyspace, table] });
    },
  });

  const importMutation = useMutation({
    mutationFn: (args: { file: string; overwrite: boolean }) =>
      importMetadata(keyspace, table, args),
    onSuccess: (imported) => {
      setDraft(imported);
      setEnumDrafts({});
      setImportOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['metadata', keyspace, table] });
    },
  });

  const sortedColumns = useMemo(
    () => (schemaQuery.data ? sortColumns(schemaQuery.data.columns) : []),
    [schemaQuery.data],
  );

  const isDirty = JSON.stringify(draft) !== JSON.stringify(metadata);

  if (schemaQuery.isLoading || metadataQuery.isLoading) {
    return <div className="text-sm text-slate-500">Loading table info...</div>;
  }

  if (schemaQuery.isError) {
    const err = schemaQuery.error as Error;
    return (
      <div className="text-sm text-red-600 dark:text-red-400">
        Failed to load schema: {err.message}
      </div>
    );
  }

  if (metadataQuery.isError) {
    const err = metadataQuery.error as Error;
    return (
      <div className="text-sm text-red-600 dark:text-red-400">
        Failed to load metadata: {err.message}
      </div>
    );
  }

  if (!schemaQuery.data) {
    return <div className="text-sm text-slate-500">No schema available.</div>;
  }

  const updateDraftColumn = (column: string, patch: Partial<ColumnMetadata>) => {
    setDraft((prev) => ({
      ...prev,
      [column]: { ...(prev[column] ?? {}), ...patch },
    }));
  };

  const handleSaveMapSchema = async (entries: MapSchemaEntry[]) => {
    if (!mapEditor) return;
    const column = mapEditor.column;
    const merged: ColumnMetadata = { ...(draft[column] ?? {}), map_schema: entries };
    // The dialog's own "Save" implies the change is final — persist it
    // immediately (and confirm it actually landed) rather than waiting for
    // the page-level Save, which is otherwise easy to forget after closing
    // the modal. Keep the dialog open on failure so the error — and the
    // user's edits — aren't lost behind the table.
    try {
      await mapSchemaMutation.mutateAsync({ column, metadata: merged });
    } catch {
      // Surfaced to the user via mapSchemaMutation.isError/.error; keep the
      // dialog open so they can retry without re-entering their edits.
      return;
    }
    updateDraftColumn(column, { map_schema: entries });
    setMapEditor(null);
  };

  const handleEnumValuesBlur = (column: string) => {
    const text = enumDrafts[column];
    if (text === undefined) return;
    updateDraftColumn(column, { enum_values: parseEnumValuesText(text) });
  };

  const handleSave = () => {
    const changed = Object.entries(draft)
      .filter(([col, m]) => JSON.stringify(m) !== JSON.stringify(metadata[col] ?? {}))
      .map(([column, meta]) => ({ column, metadata: meta }));
    if (changed.length === 0) return;
    saveMutation.mutate(changed);
  };

  const handleCancel = () => {
    setDraft(metadata);
    setEnumDrafts({});
    setMapEditor(null);
  };

  const view = schemaQuery.data.view ?? null;
  const canAlter = !readOnly && !view && !isSystemKeyspace(keyspace);
  const indexes = schemaQuery.data.indexes ?? [];
  const indexesByColumn = indexedColumns(indexes);

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">{view ? 'View Schema' : 'Table Schema'}</h2>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setCqlOpen(true)}
            title={
              view
                ? 'The CREATE MATERIALIZED VIEW statement of this view, with its options'
                : 'The CREATE TABLE statement of this table, with its options and indexes'
            }
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
          >
            Show CQL
          </button>
          {canAlter && (
            <button
              type="button"
              onClick={() => setAlterOpen(true)}
              title="Add, drop or rename columns, or change the table options"
              className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
            >
              Alter table
            </button>
          )}
          {canAlter && (
            <>
              <button
                type="button"
                onClick={() => setDestructive('truncate_table')}
                title="Delete every row of the table, keeping its schema"
                className="rounded border border-red-300 dark:border-red-800 bg-white px-3 py-1.5 text-sm text-red-700 dark:text-red-300 hover:bg-red-50"
              >
                Truncate
              </button>
              <button
                type="button"
                onClick={() => setDestructive('drop_table')}
                title="Delete the table and all its data"
                className="rounded border border-red-300 dark:border-red-800 bg-white px-3 py-1.5 text-sm text-red-700 dark:text-red-300 hover:bg-red-50"
              >
                Drop table
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              importMutation.reset();
              setImportOpen(true);
            }}
            disabled={saveMutation.isPending}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Import schema
          </button>
          <button
            type="button"
            onClick={handleCancel}
            disabled={!isDirty || saveMutation.isPending}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!isDirty || saveMutation.isPending}
            className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-400"
          >
            {saveMutation.isPending ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
      {view && (
        <section
          aria-label="View definition"
          className="mb-4 space-y-2 rounded border border-slate-200 bg-slate-50 px-4 py-3 text-sm"
        >
          <p className="text-slate-600">
            Materialized view of{' '}
            <button
              type="button"
              onClick={() => setTable(view.baseTable)}
              title={`Open ${view.baseTable}`}
              className="font-mono font-medium text-blue-700 dark:text-blue-300 underline-offset-2 hover:underline"
            >
              {view.baseTable}
            </button>
            {view.includeAllColumns ? ', with all its columns' : ''}. It is read-only: Cassandra keeps it in sync
            with the base table, so rows are inserted, edited and deleted there.
          </p>
          {view.whereClause && (
            <div>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Where</div>
              <code className="block whitespace-pre-wrap break-words font-mono text-xs text-slate-800">
                {view.whereClause}
              </code>
            </div>
          )}
        </section>
      )}
      <div className="overflow-x-auto rounded border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-600">
            <tr>
              <th className="px-3 py-2 font-semibold">Column Name</th>
              <th className="px-3 py-2 font-semibold">Type</th>
              <th className="px-3 py-2 font-semibold">Key Type</th>
              <th className="px-3 py-2 font-semibold">Hide</th>
              <th className="px-3 py-2 font-semibold">Map Schema</th>
            </tr>
          </thead>
          <tbody>
            {sortedColumns.map((col) => {
              const meta: ColumnMetadata = draft[col.name] ?? {};
              const root = rootCqlType(col.cql_type);
              const isMap = root === 'map';
              const isText = isTextLikeOrTextList(col.cql_type);
              const isList = primitiveListElementType(col.cql_type) !== null;
              const displayType = meta.display_type ?? 'text';
              const hide = meta.hide ?? false;
              return (
                <tr key={col.name} className="border-t border-slate-200">
                  <td className="px-3 py-2 font-mono">
                    {col.name}
                    {indexesByColumn.has(col.name) && <IndexedMarker indexes={indexesByColumn.get(col.name)!} />}
                  </td>
                  <td className="px-3 py-2">
                    {isText ? (
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-2">
                          {isList && <span className="text-slate-600">list of</span>}
                          <OptionDropdown
                            label={`Display type for ${col.name}`}
                            value={displayType}
                            options={isList ? DISPLAY_TYPE_OPTIONS.filter((o) => o.value !== 'JSON') : DISPLAY_TYPE_OPTIONS}
                            searchable
                            onChange={(v) => updateDraftColumn(col.name, { display_type: v })}
                            disabled={saveMutation.isPending}
                            buttonClassName="w-40"
                            listClassName="w-64"
                          />
                        </div>
                        {displayType === 'enum' && (
                          <input
                            type="text"
                            value={enumDrafts[col.name] ?? enumValuesToText(meta.enum_values)}
                            onChange={(e) =>
                              setEnumDrafts((d) => ({ ...d, [col.name]: e.target.value }))
                            }
                            onBlur={() => handleEnumValuesBlur(col.name)}
                            disabled={saveMutation.isPending}
                            placeholder="value1, value2, value3"
                            className="w-56 rounded border border-slate-300 bg-white px-2 py-1 text-sm"
                          />
                        )}
                      </div>
                    ) : (
                      <span className="font-mono text-slate-700">{col.cql_type}</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{keyKindLabel(col)}</td>
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      checked={hide}
                      onChange={(e) =>
                        updateDraftColumn(col.name, { hide: e.target.checked })
                      }
                      disabled={saveMutation.isPending}
                    />
                  </td>
                  <td className="px-3 py-2">
                    {isMap ? (
                      <button
                        type="button"
                        onClick={() =>
                          setMapEditor({
                            column: col.name,
                            current: meta.map_schema ?? [],
                          })
                        }
                        className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-100"
                      >
                        Edit Schema
                      </button>
                    ) : (
                      <span className="text-slate-400">N/A</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {saveMutation.isError ? (
        <div className="mt-3 text-sm text-red-600 dark:text-red-400">
          Save failed: {(saveMutation.error as Error).message}
        </div>
      ) : null}

      {/* Cassandra allows neither indexes nor views on a view. */}
      {!view && (
        <>
          <TableIndexes
            indexes={indexes}
            {...(canAlter ? { onCreate: () => setCreateIndexOpen(true), onDrop: setDropping } : {})}
          />
          <TableViews views={schemaQuery.data.views ?? []} onBrowse={onBrowse ?? setTable} />
        </>
      )}

      {mapEditor ? (
        <MapSchemaEditor
          column={mapEditor.column}
          initial={mapEditor.current}
          onSave={(entries) => {
            void handleSaveMapSchema(entries);
          }}
          onCancel={() => setMapEditor(null)}
          saving={mapSchemaMutation.isPending}
          errorMessage={
            mapSchemaMutation.isError ? (mapSchemaMutation.error as Error).message : null
          }
        />
      ) : null}

      <ImportSchemaDialog
        open={importOpen}
        keyspace={keyspace}
        table={table}
        willOverwrite={isDirty || Object.keys(metadata).length > 0}
        loading={importMutation.isPending}
        errorMessage={importMutation.isError ? (importMutation.error as Error).message : null}
        onCancel={() => setImportOpen(false)}
        onImport={(file) =>
          importMutation.mutate({
            file,
            overwrite: isDirty || Object.keys(metadata).length > 0,
          })
        }
      />
      <ShowCqlDialog target={cqlOpen ? { keyspace, table } : null} onClose={() => setCqlOpen(false)} />
      {canAlter && createIndexOpen && (
        <CreateIndexDialog open schema={schemaQuery.data} onClose={() => setCreateIndexOpen(false)} />
      )}
      <DropIndexDialog keyspace={keyspace} table={table} index={canAlter ? dropping : null} onClose={() => setDropping(null)} />
      <DestructiveSchemaDialog
        action={canAlter && destructive ? { kind: destructive, schema: schemaQuery.data } : null}
        onClose={() => setDestructive(null)}
      />
      {canAlter && alterOpen && (
        <AlterTableDialog open schema={schemaQuery.data} onClose={() => setAlterOpen(false)} />
      )}
    </div>
  );
}
