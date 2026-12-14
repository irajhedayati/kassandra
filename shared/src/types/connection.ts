/**
 * Connection profiles. Persisted at ~/.kassandra/config.json
 * (KASSANDRA_HOME env var overrides the directory).
 *
 * Mirrors the legacy Python ConnectionProfile shape; see
 * legacy/src/config/settings.py.
 */
import type { SavedQuery } from '../saved-query.js';

export type SslProtocol =
  | 'PROTOCOL_TLS'
  | 'PROTOCOL_TLS_CLIENT'
  | 'PROTOCOL_TLS_SERVER'
  | 'PROTOCOL_TLSv1'
  | 'PROTOCOL_TLSv1_1'
  | 'PROTOCOL_TLSv1_2'
  | 'PROTOCOL_SSLv23';

/** Every consistency level, in the order the UI lists them. */
export const CONSISTENCY_LEVELS = [
  'ANY',
  'ONE',
  'TWO',
  'THREE',
  'QUORUM',
  'ALL',
  'LOCAL_QUORUM',
  'EACH_QUORUM',
  'SERIAL',
  'LOCAL_SERIAL',
  'LOCAL_ONE',
] as const;

export type ConsistencyLevel = (typeof CONSISTENCY_LEVELS)[number];

/** The levels a lightweight transaction (`... IF ...`) can use for its Paxos phase. */
export const SERIAL_CONSISTENCY_LEVELS = ['SERIAL', 'LOCAL_SERIAL'] as const;

export type SerialConsistencyLevel = (typeof SERIAL_CONSISTENCY_LEVELS)[number];

export function isConsistencyLevel(value: unknown): value is ConsistencyLevel {
  return typeof value === 'string' && (CONSISTENCY_LEVELS as readonly string[]).includes(value);
}

export interface ConnectionProfile {
  name: string;
  hosts: string[];
  port: number;
  username: string;
  password: string;
  ssl_enabled: boolean;
  ssl_protocol: SslProtocol;
  ssl_cert_path: string;
  default_keyspace: string;
  consistency_level: ConsistencyLevel;
  connection_timeout: number;
  protocol_version: number;
  /**
   * Preferred datacenter for load-balancing. When set, the driver uses a
   * DC-aware round-robin policy that routes queries to nodes in this DC and
   * only falls back to remote DCs when the local one is unreachable. Empty
   * string disables the preference (plain round-robin over contact points,
   * matching legacy behavior).
   */
  local_datacenter: string;
  /**
   * While connected with this profile the server only runs reads: the CQL
   * editor accepts SELECT, USE and LIST statements only, and row writes and schema
   * changes are refused. Enforced by Kassandra; a Cassandra role with only
   * SELECT permission is the stronger guarantee.
   */
  read_only: boolean;
}

export interface ColumnMetadata {
  hide?: boolean;
  display_type?: string;
  map_schema?: MapSchemaEntry[];
  enum_values?: string[];
}

/** A per-table metadata file in the config directory (`<connection>-<keyspace>.<table>.json`). */
export interface TableMetadataFile {
  file: string;
  connection: string;
  keyspace: string;
  table: string;
  /** Number of columns that have metadata in the file. */
  columns: number;
}

export interface ImportTableMetadataRequest {
  /** Name of a file as returned by the file listing. */
  file: string;
  /** Replace existing metadata for the table; without it an existing non-empty one is a 409. */
  overwrite?: boolean;
}

export interface MapSchemaEntry {
  key: string;
  label: string;
  /**
   * How this key's value should be rendered/edited. Same vocabulary as
   * `ColumnMetadata.display_type` ('text' | 'JSON' | 'enum') since map
   * values are always CQL text — this just picks the widget.
   */
  display_type?: string;
  /** Allowed values when `display_type === 'enum'`. */
  enum_values?: string[];
}

export interface AppSettings {
  connections: ConnectionProfile[];
  last_connection_name: string;
  /** Favorite keyspace names, keyed by connection profile name. */
  favorite_keyspaces: Record<string, string[]>;
  saved_queries: SavedQuery[];
}

export interface ConnectionStatus {
  connected: boolean;
  profileName: string | null;
  keyspace: string | null;
  /** The connected profile is read-only (see `ConnectionProfile.read_only`); false when not connected. */
  readOnly: boolean;
  /** The consistency level statements run at unless a request overrides it; absent when not connected. */
  consistency?: ConsistencyLevel;
}

export const DEFAULT_PROFILE: ConnectionProfile = {
  name: '',
  hosts: ['127.0.0.1'],
  port: 9042,
  username: '',
  password: '',
  ssl_enabled: false,
  ssl_protocol: 'PROTOCOL_TLS',
  ssl_cert_path: '',
  default_keyspace: '',
  consistency_level: 'LOCAL_ONE',
  connection_timeout: 5,
  // v4 is the highest version the Node cassandra-driver accepts as an
  // explicit maxVersion. v5/v6 constants exist but the driver rejects them
  // during option validation.
  protocol_version: 4,
  local_datacenter: '',
  read_only: false,
};
