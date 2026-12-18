import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { ColumnMetadata, Row, TableSchema, UdtDefinition } from '@kassandra/shared';
import { parseCqlType, rootCqlType } from '@kassandra/shared';
import { useUdtTypes } from '../../state/udtTypes.js';
import { toDraft, toJson } from './fields/structured.js';
import { getSchema } from '../../api/schema.js';
import { getMetadata } from '../../api/metadata.js';
import { useCqlDraft } from '../../state/cqlDraft.js';
import { buildUpdateCql } from '../../utils/cqlLiteral.js';
import { DynamicForm, type UpdateDiff } from './DynamicForm.js';

interface Props {
  keyspace: string;
  table: string;
  /** Existing row values; primary-key fields are required and disabled. */
  initial: Row;
  /** Optional callback fired after the update CQL has been generated. */
  onSuccess?: () => void;
  /** Optional cancel handler (shows the cancel button when provided). */
  onCancel?: () => void;
  /** Column metadata, when already fetched by a caller (e.g. RowDetail). */
  metadata?: Record<string, ColumnMetadata>;
}

function splitKeysAndScalarUpdates(
  schema: TableSchema,
  values: Record<string, string>,
  initial: Row,
  changedColumns: Set<string>,
): { keys: Row; scalarUpdates: Row } {
  const keys: Row = {};
  const scalarUpdates: Row = {};
  for (const col of schema.columns) {
    if (col.kind === 'partition_key' || col.kind === 'clustering') {
      // Use the original initial value to avoid relying on string round-trip
      // for typed PK values (uuid, int, etc.).
      const original = initial[col.name];
      if (original !== undefined) {
        keys[col.name] = original;
      } else {
        const v = values[col.name];
        if (v !== undefined && v !== '') keys[col.name] = v;
      }
    } else if (rootCqlType(col.cql_type) !== 'map' && changedColumns.has(col.name)) {
      const v = values[col.name];
      if (v !== undefined && v !== '') scalarUpdates[col.name] = v;
    }
  }
  return { keys, scalarUpdates };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The fields of each changed non-frozen UDT column that differ from the row:
 * column → field → new value. Those columns are then updated field by field
 * (`SET home.street = ...`); frozen UDTs, tuples and everything else are
 * replaced whole. The original is read the way the editor reads it, so a
 * field left alone never counts as changed.
 */
function udtFieldUpdates(
  schema: TableSchema,
  values: Record<string, string>,
  initial: Row,
  changedColumns: Set<string>,
  types: readonly UdtDefinition[],
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const col of schema.columns) {
    if (!changedColumns.has(col.name)) continue;
    const node = parseCqlType(col.cql_type, types);
    if (node.kind !== 'udt' || node.frozen) continue;
    let next: unknown;
    try {
      next = JSON.parse(values[col.name] ?? '');
    } catch {
      continue;
    }
    const before = initial[col.name];
    // A UDT that was null (or is cleared) is written whole.
    if (!isPlainObject(next) || !isPlainObject(before)) continue;
    const was = toJson(node, toDraft(node, before)) as Record<string, unknown>;
    const fields: Record<string, unknown> = {};
    for (const f of node.fields) {
      if (JSON.stringify(next[f.name] ?? null) !== JSON.stringify(was[f.name] ?? null)) fields[f.name] = next[f.name];
    }
    out[col.name] = fields;
  }
  return out;
}

/**
 * Schema-driven UPDATE form. Used by RowDetail. Primary-key fields are
 * rendered disabled; instead of updating directly, generates the
 * equivalent `UPDATE` statement and pushes it into the CQL editor so the
 * user can review/edit it before running it themselves.
 */
export function UpdateForm(props: Props) {
  const { keyspace, table, initial, onSuccess, onCancel, metadata } = props;
  const pushQuery = useCqlDraft((s) => s.pushQuery);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const schemaQuery = useQuery({
    queryKey: ['schema', keyspace, table],
    queryFn: () => getSchema(keyspace, table),
  });

  const metadataQuery = useQuery({
    queryKey: ['metadata', keyspace, table],
    queryFn: () => getMetadata(keyspace, table),
    enabled: metadata === undefined,
  });

  const effectiveMetadata = metadata ?? metadataQuery.data;
  const { types } = useUdtTypes(schemaQuery.data);

  if (schemaQuery.isLoading) {
    return <div className="text-sm text-slate-500">Loading schema…</div>;
  }
  if (schemaQuery.isError || !schemaQuery.data) {
    const msg =
      schemaQuery.error instanceof Error
        ? schemaQuery.error.message
        : 'Failed to load schema.';
    return (
      <div className="rounded border border-red-200 dark:border-red-900 bg-red-50 px-3 py-2 text-sm text-red-700 dark:text-red-300">
        {msg}
      </div>
    );
  }

  const schema = schemaQuery.data;

  return (
    <div className="space-y-3">
      {infoMessage && (
        <div className="rounded border border-blue-200 dark:border-blue-800 bg-blue-50 px-3 py-2 text-sm text-blue-700 dark:text-blue-300">
          {infoMessage}
        </div>
      )}
      {errorMessage && (
        <div className="rounded border border-red-200 dark:border-red-900 bg-red-50 px-3 py-2 text-sm text-red-700 dark:text-red-300">
          {errorMessage}
        </div>
      )}
      <DynamicForm
        schema={schema}
        mode="update"
        initial={initial}
        metadata={effectiveMetadata}
        submitLabel="Generate CQL"
        onSubmit={(values, diff: UpdateDiff | undefined) => {
          setErrorMessage(null);
          setInfoMessage(null);
          if (!diff || diff.changedColumns.size === 0) {
            setErrorMessage('No columns changed.');
            return;
          }
          const { keys, scalarUpdates } = splitKeysAndScalarUpdates(
            schema,
            values,
            initial,
            diff.changedColumns,
          );
          const fieldUpdates = udtFieldUpdates(schema, values, initial, diff.changedColumns, types);
          for (const name of Object.keys(fieldUpdates)) delete scalarUpdates[name];
          const hasFieldChanges = Object.values(fieldUpdates).some((f) => Object.keys(f).length > 0);
          if (
            Object.keys(scalarUpdates).length === 0 &&
            !hasFieldChanges &&
            Object.keys(diff.mapDiffs).length === 0
          ) {
            setErrorMessage('No columns changed.');
            return;
          }
          const cql = buildUpdateCql(
            schema.keyspace,
            schema.table_name,
            schema.columns,
            keys,
            scalarUpdates,
            diff.mapDiffs,
            { types, fieldUpdates },
          );
          pushQuery(cql);
          setInfoMessage('UPDATE statement sent to the CQL editor below; review and execute it there.');
          onSuccess?.();
        }}
      />
      {onCancel && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="rounded border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
