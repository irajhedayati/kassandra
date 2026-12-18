/**
 * Cassandra schema model. Mirrors legacy/src/database/model.py.
 */

export type ColumnKind = 'partition_key' | 'clustering' | 'regular' | 'static';
export type ClusteringOrder = 'ASC' | 'DESC';

export interface ColumnInfo {
  name: string;
  /** Raw CQL type string, e.g. "text", "list<text>", "map<text, int>", "frozen<map<text, text>>" */
  cql_type: string;
  kind: ColumnKind;
  position: number;
  clustering_order: ClusteringOrder;
}

export interface TableSchema {
  keyspace: string;
  table_name: string;
  columns: ColumnInfo[];
  /**
   * GET /api/schema/keyspaces/:ks/tables/:t only (empty lists when there are
   * none): the table's secondary indexes and the materialized views built on it.
   */
  indexes?: IndexInfo[];
  views?: ViewInfo[];
  /** Set when `table_name` is a materialized view (read-only: Cassandra writes it from its base table). */
  view?: ViewInfo;
  /** GET .../tables/:t only, for a table: the options ALTER TABLE can change, as they are now. */
  options?: TableOptions;
}

/** A table's current options (from system_schema.tables), in the terms of TableOptionChanges. */
export interface TableOptions {
  comment: string;
  defaultTimeToLive: number;
  gcGraceSeconds: number;
  /** The strategy's short class name, e.g. `SizeTieredCompactionStrategy`; null when unknown. */
  compaction: string | null;
  /** The compressor's short class name, e.g. `LZ4Compressor`, or `none` when compression is off; null when unknown. */
  compression: string | null;
  caching: TableCaching | null;
}

/**
 * How an index is implemented: a legacy secondary index (`CREATE INDEX`), a
 * storage-attached index (SAI, Cassandra 5), SASI, or another custom class.
 */
export type IndexImplementation = 'secondary' | 'sai' | 'sasi' | 'custom';

/** What part of a collection column an index covers; null for a plain column. */
export type IndexTargetType = 'keys' | 'values' | 'entries' | 'full';

/** A row of system_schema.indexes. */
export interface IndexInfo {
  name: string;
  /** The table it indexes. */
  table: string;
  /** As Cassandra stores it: `COMPOSITES`, `KEYS` or `CUSTOM`. */
  kind: string;
  implementation: IndexImplementation;
  /** The indexed column as CQL, as Cassandra stores it: `v`, `"Name"`, `keys(m)`, `values(l)`, `entries(m)`, `full(f)`. */
  target: string;
  /** The indexed column's name (unquoted). */
  column: string;
  targetType: IndexTargetType | null;
  /** Class of a custom index (`CREATE CUSTOM INDEX ... USING`), e.g. `org.apache.cassandra.index.sai.StorageAttachedIndex`. */
  className: string | null;
  /** The other options (`WITH OPTIONS`), without `target` and `class_name`. */
  options: Record<string, string>;
  /** The CREATE INDEX statement. */
  cql: string;
}

/** A materialized view (a row of system_schema.views). */
export interface ViewInfo {
  keyspace: string;
  name: string;
  baseTable: string;
  /** As Cassandra stores it, e.g. `c IS NOT NULL AND k IS NOT NULL`. */
  whereClause: string;
  /** `SELECT *`: the view has every column of the base table. */
  includeAllColumns: boolean;
  /** The view's own columns and primary key, ordered like TableSchema's. */
  columns: ColumnInfo[];
  /** The CREATE MATERIALIZED VIEW statement. */
  cql: string;
}

/** A user-defined type (a row of system_schema.types). */
export interface UserTypeInfo {
  keyspace: string;
  name: string;
  /** In declaration order; `type` is the CQL type and may name other UDTs, e.g. `frozen<address>`. */
  fields: { name: string; type: string }[];
  /**
   * GET .../objects only (empty elsewhere): the tables with a column of this
   * type, directly or through another type, by name.
   */
  usedBy: string[];
  /** The CREATE TYPE statement. */
  cql: string;
}

/** A user-defined function (a row of system_schema.functions). */
export interface FunctionInfo {
  keyspace: string;
  name: string;
  /** `name(type, ...)`: functions can be overloaded, so this is what tells them apart. */
  signature: string;
  arguments: { name: string; type: string }[];
  returnType: string;
  /** E.g. `java`, `javascript`. */
  language: string;
  body: string;
  /** CALLED ON NULL INPUT (true) or RETURNS NULL ON NULL INPUT (false). */
  calledOnNullInput: boolean;
  /** The CREATE FUNCTION statement. */
  cql: string;
}

/** A user-defined aggregate (a row of system_schema.aggregates). */
export interface AggregateInfo {
  keyspace: string;
  name: string;
  /** `name(type, ...)`, as for functions. */
  signature: string;
  argumentTypes: string[];
  returnType: string;
  /** SFUNC: called with the state and each row's values. */
  stateFunction: string;
  /** STYPE */
  stateType: string;
  /** FINALFUNC, if any: turns the last state into the result. */
  finalFunction: string | null;
  /** INITCOND, as a CQL literal (e.g. `(0, 0)`), if any. */
  initialCondition: string | null;
  /** The CREATE AGGREGATE statement. */
  cql: string;
}

/**
 * GET /api/schema/keyspaces/:ks/objects: the keyspace's replication settings
 * and everything in it but its tables, each list sorted by name.
 */
export interface KeyspaceObjects {
  /** The replication map, e.g. `{ class: 'org.apache.cassandra.locator.NetworkTopologyStrategy', dc1: '3' }`. */
  replication: Record<string, string>;
  durableWrites: boolean;
  views: ViewInfo[];
  types: UserTypeInfo[];
  functions: FunctionInfo[];
  aggregates: AggregateInfo[];
}

export interface KeyspaceList {
  keyspaces: string[];
}

/** GET /api/schema/keyspaces/:ks/tables: the keyspace's tables and materialized views, each sorted by name. */
export interface TableList {
  tables: string[];
  views: string[];
}

/**
 * GET /api/schema/keyspaces/:ks/cql and /keyspaces/:ks/tables/:t/cql: `;`-terminated CQL, like cqlsh DESCRIBE.
 * A keyspace: CREATE KEYSPACE, then its types, functions and aggregates. A table: CREATE TABLE, then its
 * indexes and the views built on it. A view: CREATE MATERIALIZED VIEW.
 */
export interface SchemaCql {
  cql: string;
}

export type ReplicationStrategy = 'SimpleStrategy' | 'NetworkTopologyStrategy';

/** Body of POST /api/schema/keyspaces. Mirrors CQL CREATE KEYSPACE. */
export interface CreateKeyspaceRequest {
  name: string;
  strategy: ReplicationStrategy;
  /** SimpleStrategy only. */
  replicationFactor?: number;
  /** NetworkTopologyStrategy only: datacenter name → replicas. */
  datacenters?: Record<string, number>;
  durableWrites: boolean;
  ifNotExists: boolean;
}

export type CompactionStrategy =
  | 'SizeTieredCompactionStrategy'
  | 'LeveledCompactionStrategy'
  | 'TimeWindowCompactionStrategy';

export type CompressionAlgorithm =
  | 'LZ4Compressor'
  | 'SnappyCompressor'
  | 'DeflateCompressor'
  | 'none';

export interface CreateTableColumn {
  name: string;
  /** Full CQL type, e.g. `text`, `list<int>`, `frozen<map<text, int>>`. */
  type: string;
  /** Position in the primary key follows the order of the columns array. */
  kind: ColumnKind;
  /** Clustering columns only. */
  order?: ClusteringOrder;
}

/** Body of POST /api/schema/keyspaces/:keyspace/tables. Mirrors CQL CREATE TABLE. */
export interface CreateTableRequest {
  keyspace: string;
  name: string;
  ifNotExists: boolean;
  columns: CreateTableColumn[];
  comment?: string;
  defaultTimeToLive?: number;
  gcGraceSeconds?: number;
  compaction?: CompactionStrategy;
  compression?: CompressionAlgorithm;
}

/** How a keyspace's replicas are placed: the replication map of CREATE / ALTER KEYSPACE. */
export interface ReplicationSettings {
  strategy: ReplicationStrategy;
  /** SimpleStrategy only. */
  replicationFactor?: number;
  /** NetworkTopologyStrategy only: datacenter name → replicas. */
  datacenters?: Record<string, number>;
}

/** Body of ALTER KEYSPACE (PATCH /api/schema/keyspaces/:keyspace): what to change, at least one of them. */
export interface AlterKeyspaceRequest {
  replication?: ReplicationSettings;
  durableWrites?: boolean;
}

/** `caching = {'keys': ..., 'rows_per_partition': ...}`: what each node keeps in its cache. */
export interface TableCaching {
  keys: 'ALL' | 'NONE';
  /** ALL, NONE, or how many rows of each partition. */
  rowsPerPartition: 'ALL' | 'NONE' | number;
}

/** Table options to change with ALTER TABLE ... WITH; the ones left out keep their value. */
export interface TableOptionChanges {
  /** '' clears the comment. */
  comment?: string;
  defaultTimeToLive?: number;
  gcGraceSeconds?: number;
  compaction?: CompactionStrategy;
  compression?: CompressionAlgorithm;
  caching?: TableCaching;
}

/** One ALTER TABLE statement. */
export type AlterTableChange =
  | { kind: 'add_column'; name: string; type: string; static?: boolean }
  | { kind: 'drop_column'; name: string }
  /** Only primary key columns can be renamed. */
  | { kind: 'rename_column'; from: string; to: string }
  | { kind: 'options'; options: TableOptionChanges };

/** Body of PATCH /api/schema/keyspaces/:keyspace/tables/:table: the changes, run in order. */
export interface AlterTableRequest {
  changes: AlterTableChange[];
}

/** One change of an ALTER TABLE plan: its statement, or why it can't be made. */
export type AlterTableStep = { change: AlterTableChange; cql: string } | { change: AlterTableChange; error: string };

/** What became of one statement of a schema change. */
export interface SchemaStatementResult {
  cql: string;
  /** `skipped`: not run, because an earlier statement failed. */
  status: 'applied' | 'failed' | 'skipped';
  /** Cassandra's error, for a failed statement. */
  error?: string;
}

/**
 * Payload of the schema change routes (ALTER, TRUNCATE, DROP): each statement
 * in the order run, stopping at the first that fails.
 */
export interface SchemaChangeResult {
  /** Every statement was applied. */
  success: boolean;
  statements: SchemaStatementResult[];
  /**
   * Whether the nodes agreed on the new schema in time (true when nothing was
   * applied). False: the change is made, but not every node sees it yet.
   */
  schemaAgreement: boolean;
  /** The failure, or the warning about schema agreement. */
  message?: string;
}

/** What CREATE INDEX makes: a secondary index, or a storage-attached index (SAI, Cassandra 5.0+ / DSE 6.8+). */
export type CreateIndexKind = 'secondary' | 'sai';

/** What part of the column an index covers: the column itself, or a collection's keys, values, entries or whole frozen value. */
export type CreateIndexTarget = 'column' | IndexTargetType;

/** Body of POST /api/schema/keyspaces/:keyspace/tables/:table/indexes. */
export interface CreateIndexRequest {
  column: string;
  /** Default: `values` for a non-frozen collection, `full` for a frozen one, `column` otherwise. */
  target?: CreateIndexTarget;
  kind: CreateIndexKind;
  /** Left out: Cassandra names it `<table>_<column>_idx`. */
  name?: string;
  ifNotExists?: boolean;
}

/** GET /api/schema/capabilities: what the connected cluster supports. */
export interface ClusterCapabilities {
  /** `release_version` of system.local, e.g. `5.0.2` (for DSE, the Cassandra version it is based on). */
  releaseVersion: string | null;
  /** `dse_version` of system.local on DataStax Enterprise, else null. */
  dseVersion: string | null;
  /** Storage-attached indexes: Cassandra 5.0 and later, DSE 6.8 and later. */
  sai: boolean;
}
