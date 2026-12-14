import type { ConsistencyLevel, SerialConsistencyLevel } from './connection.js';
import type { RowFormat } from '../row-encoding.js';

/**
 * Query result envelopes; used by both the data grid (paginated table reads)
 * and the raw CQL editor.
 *
 * Cassandra paging-state is server-side opaque bytes; we encode it as base64
 * over the wire so the React client can pass it back unchanged.
 */

export type CqlValue =
  | null
  | string
  | number
  | boolean
  | CqlValue[]
  | { [k: string]: CqlValue };

export type Row = Record<string, CqlValue>;

/** TTL and write time of one cell, as selected with `TTL(col)` / `WRITETIME(col)`. */
export interface CellMeta {
  /** Remaining seconds, or null when the cell has no TTL (or is null). */
  ttl: number | null;
  /** Microseconds since the epoch, as a string to keep its precision; null for a null cell. */
  writetime: string | null;
}

/** Column name -> cell metadata, for the columns that support TTL/WRITETIME. */
export type RowMeta = Record<string, CellMeta>;

export interface QueryResult {
  success: true;
  rows: Row[];
  /** Base64-encoded paging state, or null if there's no next page. */
  pagingState: string | null;
  hasMorePages: boolean;
  /**
   * Data browser only, when the request set `withTtlWritetime`: one entry per
   * row (same order as `rows`), kept apart from the row so it can't clash
   * with real column names. Empty objects when no column is eligible.
   */
  meta?: RowMeta[];
  /** Optional informational message (e.g. for non-SELECT statements). */
  message?: string;
  /**
   * Raw CQL only. Rows/cells a write touched, when the server can tell:
   * INSERT counts the row it writes; DELETE counts what its WHERE clause
   * matched just before it ran (Cassandra itself doesn't report this).
   */
  affected?: { count: number; unit: 'row' | 'cell' };
  /** Raw CQL only. False when a lightweight transaction (IF ...) was not applied. */
  applied?: boolean;
  /** Raw CQL only. The consistency level the statement ran at (the request's, else the profile's). */
  consistency?: ConsistencyLevel;
  /**
   * Raw CQL only, for conditional statements (`INSERT/UPDATE/DELETE ... IF`, or a batch of them):
   * the serial consistency of their Paxos phase (the request's, else Cassandra's default SERIAL).
   */
  serialConsistency?: SerialConsistencyLevel;
}

export interface QueryError {
  success: false;
  message: string;
  /** Raw CQL only, when the statement ran and failed: as in QueryResult. */
  consistency?: ConsistencyLevel;
  serialConsistency?: SerialConsistencyLevel;
}

export type QueryResponse = QueryResult | QueryError;

/**
 * - 'eq': column = value
 * - 'contains': list/set/map CONTAINS value (map: matches a value, not a key)
 * - 'contains_key': map CONTAINS KEY value
 * - 'map_entry_eq': map[mapKey] = value (requires `mapKey`)
 */
export type FilterOperator = 'eq' | 'contains' | 'contains_key' | 'map_entry_eq';

export interface FilterCondition {
  column: string;
  operator: FilterOperator;
  /** Required when operator is 'map_entry_eq'; the key to index into the map. */
  mapKey?: string;
  /** Formatted client-side as a string; coerced server-side to the column's CQL type. */
  value: string;
}

export interface PaginatedReadRequest {
  pageSize: number;
  /** Base64-encoded paging state, or null/undefined to start from the first page. */
  pagingState?: string | null;
  filters?: FilterCondition[];
  /** Also select TTL and WRITETIME of every eligible column, returned as `meta`. */
  withTtlWritetime?: boolean;
}

export interface CqlExecRequest {
  query: string;
  /** Values (as strings) and declared types for `:name` parameters in `query`. */
  params?: Record<string, { type: string; value: string }>;
  pageSize?: number;
  pagingState?: string | null;
  /** Overrides the profile's consistency level for this statement. */
  consistency?: ConsistencyLevel;
  /** Serial consistency for a conditional statement (`... IF ...`); ignored for others. */
  serialConsistency?: SerialConsistencyLevel;
}

/**
 * Body of `POST /api/data/:keyspace/:table/export`. The response is the file,
 * streamed, or `{ success: false, message }` if the request is refused.
 */
export interface DataExportRequest {
  format: RowFormat;
  /** Columns to write, in order; every column of the table by default. */
  columns?: string[];
  filters?: FilterCondition[];
  /** Adds `<column>.ttl` and `<column>.writetime` after each eligible column, as Copy does. */
  withTtlWritetime?: boolean;
  /** Stop after this many rows; every row by default. */
  maxRows?: number;
}

/** Body of `POST /api/cql/export`: one SELECT, with its parameters, streamed as a file. */
export interface CqlExportRequest {
  query: string;
  params?: Record<string, { type: string; value: string }>;
  consistency?: ConsistencyLevel;
  format: RowFormat;
  maxRows?: number;
}
