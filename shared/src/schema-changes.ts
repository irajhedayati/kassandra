/**
 * ALTER TABLE, ALTER KEYSPACE, TRUNCATE, DROP TABLE and DROP KEYSPACE
 * statement builders, shared so the client can preview exactly what the
 * server will run (like `buildCreateTableCql`). DDL takes no bind markers, so
 * names are quoted exactly as given (`quoteIdent`) and everything else is
 * validated here, with messages meant for the user.
 *
 * ALTER TABLE is one statement per change, checked in order against the
 * table's current schema (each change sees the ones before it), so a preview
 * can say which change is wrong and why: `planAlterTable` returns a step per
 * change, `buildAlterTableCql` the statements or the first error.
 *
 * Existing names (the keyspace, table, a column to drop or rename) are taken
 * as they are; new names (a column to add, a rename's target) must be plain
 * identifiers, as for CREATE TABLE.
 *
 * References: https://cassandra.apache.org/doc/latest/cassandra/developing/cql/ddl.html
 */
import {
  CqlBuildError,
  compactionOption,
  compressionOption,
  isValidNewName,
  nonNegativeInt,
  normalizeCqlType,
  quoteIdent,
  quoteString,
} from './create-table.js';
import type {
  AlterKeyspaceRequest,
  AlterTableChange,
  AlterTableStep,
  ColumnKind,
  ReplicationSettings,
  TableOptionChanges,
  TableSchema,
} from './types/schema.js';

/** Cassandra's own keyspaces: hidden from the keyspace list, and their schema is never changed from Kassandra. */
export const SYSTEM_KEYSPACES: readonly string[] = [
  'system',
  'system_auth',
  'system_schema',
  'system_distributed',
  'system_traces',
  'system_views',
  'system_virtual_schema',
];

export const isSystemKeyspace = (keyspace: string): boolean => SYSTEM_KEYSPACES.includes(keyspace);

const tableName = (keyspace: string, table: string) => `${quoteIdent(keyspace)}.${quoteIdent(table)}`;

function requireName(name: string, what: string): void {
  if (name.trim() === '') throw new CqlBuildError(`Select a ${what}`);
}

const NEW_NAME_RULE = 'must start with a letter and contain only letters, digits and underscores (at most 48)';

// ---------------------------------------------------------------------------
// Replication (CREATE and ALTER KEYSPACE)

function replicas(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new CqlBuildError(`${label} must be a whole number of at least 1`);
  }
  return value;
}

/** The replication map: `{'class': 'SimpleStrategy', 'replication_factor': 3}` or one entry per datacenter. */
export function replicationCql(settings: ReplicationSettings): string {
  if (settings.strategy === 'SimpleStrategy') {
    const rf = replicas(settings.replicationFactor, 'Replication factor');
    return `{'class': 'SimpleStrategy', 'replication_factor': ${rf}}`;
  }
  if (settings.strategy === 'NetworkTopologyStrategy') {
    const entries = Object.entries(settings.datacenters ?? {});
    if (entries.length === 0) throw new CqlBuildError('Add at least one datacenter');
    const parts = entries.map(([dc, n]) => {
      if (dc.trim() === '') throw new CqlBuildError('Datacenter name is required');
      return `${quoteString(dc)}: ${replicas(n, `Replicas for "${dc}"`)}`;
    });
    return `{'class': 'NetworkTopologyStrategy', ${parts.join(', ')}}`;
  }
  throw new CqlBuildError('Unknown replication strategy');
}

/** ALTER KEYSPACE with the new replication and/or durable writes. */
export function buildAlterKeyspaceCql(keyspace: string, req: AlterKeyspaceRequest): string {
  requireName(keyspace, 'keyspace');
  const parts: string[] = [];
  if (req.replication) parts.push(`REPLICATION = ${replicationCql(req.replication)}`);
  if (req.durableWrites !== undefined) parts.push(`DURABLE_WRITES = ${req.durableWrites ? 'true' : 'false'}`);
  if (parts.length === 0) throw new CqlBuildError('Change the replication or durable writes');
  return `ALTER KEYSPACE ${quoteIdent(keyspace)} WITH ${parts.join(' AND ')}`;
}

// ---------------------------------------------------------------------------
// TRUNCATE and DROP

/**
 * TRUNCATE TABLE (CQL has no IF EXISTS for it). With the table's schema, a
 * materialized view is refused: Cassandra only truncates a view through its
 * base table.
 */
export function buildTruncateTableCql(keyspace: string, table: string, schema?: TableSchema): string {
  requireName(keyspace, 'keyspace');
  requireName(table, 'table');
  if (schema?.view) {
    throw new CqlBuildError(
      `${table} is a materialized view: truncate its base table ${schema.view.baseTable} instead, which empties the view too`,
    );
  }
  return `TRUNCATE TABLE ${tableName(keyspace, table)}`;
}

/**
 * DROP TABLE [IF EXISTS]. With the table's schema, a materialized view, and a
 * table that still has views, are refused (as Cassandra would).
 */
export function buildDropTableCql(
  keyspace: string,
  table: string,
  { ifExists = false }: { ifExists?: boolean } = {},
  schema?: TableSchema,
): string {
  requireName(keyspace, 'keyspace');
  requireName(table, 'table');
  if (schema?.view) {
    throw new CqlBuildError(`${table} is a materialized view, not a table: DROP TABLE can't remove it`);
  }
  const views = schema?.views ?? [];
  if (views.length > 0) {
    throw new CqlBuildError(
      `${table} has materialized views (${views.map((v) => v.name).join(', ')}): drop them before the table`,
    );
  }
  return `DROP TABLE ${ifExists ? 'IF EXISTS ' : ''}${tableName(keyspace, table)}`;
}

/** DROP KEYSPACE [IF EXISTS]: the keyspace and everything in it. */
export function buildDropKeyspaceCql(keyspace: string, { ifExists = false }: { ifExists?: boolean } = {}): string {
  requireName(keyspace, 'keyspace');
  return `DROP KEYSPACE ${ifExists ? 'IF EXISTS ' : ''}${quoteIdent(keyspace)}`;
}

// ---------------------------------------------------------------------------
// ALTER TABLE

interface Column {
  kind: ColumnKind;
  type: string;
}

const isKey = (kind: ColumnKind) => kind === 'partition_key' || kind === 'clustering';

/** The `WITH` options of an options change; at least one. */
export function tableOptionClauses(options: TableOptionChanges): string[] {
  const clauses: string[] = [];
  if (options.comment !== undefined) clauses.push(`comment = ${quoteString(options.comment)}`);
  const ttl = nonNegativeInt(options.defaultTimeToLive, 'Default TTL');
  if (ttl !== undefined) clauses.push(`default_time_to_live = ${ttl}`);
  const gc = nonNegativeInt(options.gcGraceSeconds, 'GC grace seconds');
  if (gc !== undefined) clauses.push(`gc_grace_seconds = ${gc}`);
  if (options.compaction !== undefined) clauses.push(compactionOption(options.compaction));
  if (options.compression !== undefined) clauses.push(compressionOption(options.compression));
  if (options.caching !== undefined) {
    const { keys, rowsPerPartition } = options.caching;
    if (keys !== 'ALL' && keys !== 'NONE') throw new CqlBuildError('Key caching must be ALL or NONE');
    if (
      rowsPerPartition !== 'ALL' &&
      rowsPerPartition !== 'NONE' &&
      !(Number.isInteger(rowsPerPartition) && rowsPerPartition > 0)
    ) {
      throw new CqlBuildError('Rows per partition must be ALL, NONE or a whole number of at least 1');
    }
    clauses.push(`caching = {'keys': '${keys}', 'rows_per_partition': '${rowsPerPartition}'}`);
  }
  if (clauses.length === 0) throw new CqlBuildError('Choose at least one option to change');
  return clauses;
}

/** The statement for one change, against `columns` (updated in place when it is valid). */
function alterStatement(
  schema: TableSchema,
  columns: Map<string, Column>,
  change: AlterTableChange,
): string {
  const table = tableName(schema.keyspace, schema.table_name);
  const indexesOn = (name: string) => (schema.indexes ?? []).filter((i) => i.column === name).map((i) => i.name);
  const views = (schema.views ?? []).map((v) => v.name);

  switch (change.kind) {
    case 'add_column': {
      if (!isValidNewName(change.name)) throw new CqlBuildError(`Column name "${change.name}" ${NEW_NAME_RULE}`);
      const type = normalizeCqlType(change.type);
      const existing = columns.get(change.name);
      if (existing) {
        throw new CqlBuildError(
          `Column "${change.name}" already exists (${existing.type}): Cassandra can't change a column's type`,
        );
      }
      const all = [...columns.values()];
      if (change.static) {
        if (!all.some((c) => c.kind === 'clustering')) {
          throw new CqlBuildError(`Static column "${change.name}" needs a table with clustering columns`);
        }
        if (type === 'counter') throw new CqlBuildError('Counter columns cannot be static');
      }
      const counterTable = all.some((c) => !isKey(c.kind) && c.type === 'counter');
      if (type === 'counter' && !counterTable) {
        throw new CqlBuildError(`Counter column "${change.name}" can only be added to a table of counters`);
      }
      if (type !== 'counter' && counterTable) {
        throw new CqlBuildError(`A table of counters can only get more counter columns, not ${type}`);
      }
      columns.set(change.name, { kind: change.static ? 'static' : 'regular', type });
      return `ALTER TABLE ${table} ADD ${quoteIdent(change.name)} ${type}${change.static ? ' STATIC' : ''}`;
    }

    case 'drop_column': {
      const column = columns.get(change.name);
      if (!column) throw new CqlBuildError(`Column "${change.name}" doesn't exist`);
      if (isKey(column.kind)) {
        throw new CqlBuildError(`Key column "${change.name}" can't be dropped: it is part of the primary key`);
      }
      const indexes = indexesOn(change.name);
      if (indexes.length > 0) {
        throw new CqlBuildError(`Column "${change.name}" is indexed (${indexes.join(', ')}): drop the index first`);
      }
      if (views.length > 0) {
        throw new CqlBuildError(
          `Columns can't be dropped from a table with materialized views (${views.join(', ')})`,
        );
      }
      columns.delete(change.name);
      return `ALTER TABLE ${table} DROP ${quoteIdent(change.name)}`;
    }

    case 'rename_column': {
      const column = columns.get(change.from);
      if (!column) throw new CqlBuildError(`Column "${change.from}" doesn't exist`);
      if (!isKey(column.kind)) {
        throw new CqlBuildError(`Only primary key columns can be renamed; "${change.from}" is a ${column.kind} column`);
      }
      if (!isValidNewName(change.to)) throw new CqlBuildError(`New name "${change.to}" ${NEW_NAME_RULE}`);
      if (change.to === change.from) throw new CqlBuildError(`Column "${change.from}" already has that name`);
      if (columns.has(change.to)) throw new CqlBuildError(`Column "${change.to}" already exists`);
      const indexes = indexesOn(change.from);
      if (indexes.length > 0) {
        throw new CqlBuildError(`Column "${change.from}" is indexed (${indexes.join(', ')}): drop the index first`);
      }
      columns.delete(change.from);
      columns.set(change.to, column);
      return `ALTER TABLE ${table} RENAME ${quoteIdent(change.from)} TO ${quoteIdent(change.to)}`;
    }

    case 'options':
      return `ALTER TABLE ${table} WITH ${tableOptionClauses(change.options).join(' AND ')}`;

    default:
      throw new CqlBuildError('Unknown change');
  }
}

/**
 * One step per change, in order: its ALTER TABLE statement, or why it can't
 * be made. Each valid change is applied to the schema the next one sees; an
 * invalid one is not. A materialized view can't be altered this way at all.
 */
export function planAlterTable(schema: TableSchema, changes: AlterTableChange[]): AlterTableStep[] {
  const columns = new Map(schema.columns.map((c) => [c.name, { kind: c.kind, type: c.cql_type }]));
  return changes.map((change) => {
    try {
      if (schema.view) {
        throw new CqlBuildError(`${schema.table_name} is a materialized view: change its base table ${schema.view.baseTable} instead`);
      }
      return { change, cql: alterStatement(schema, columns, change) };
    } catch (err) {
      if (!(err instanceof CqlBuildError)) throw err;
      return { change, error: err.message };
    }
  });
}

/** The ALTER TABLE statements for `changes`, in order; throws a CqlBuildError for the first invalid one. */
export function buildAlterTableCql(schema: TableSchema, changes: AlterTableChange[]): string[] {
  if (changes.length === 0) throw new CqlBuildError('Add at least one change');
  const steps = planAlterTable(schema, changes);
  const failed = steps.findIndex((s) => 'error' in s);
  if (failed >= 0) {
    const step = steps[failed] as { error: string };
    throw new CqlBuildError(changes.length > 1 ? `Change ${failed + 1}: ${step.error}` : step.error);
  }
  return steps.map((s) => (s as { cql: string }).cql);
}
