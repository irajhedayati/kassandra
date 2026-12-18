/**
 * What the connected cluster can do, from `system.local` of the node the
 * driver asked: its `release_version` (on DataStax Enterprise, the Cassandra
 * version it builds on) and, on DSE only, `dse_version`. `SELECT *` because
 * selecting `dse_version` by name fails on Apache Cassandra.
 */
import type { Client as CassandraClient } from 'cassandra-driver';
import { supportsSai, type ClusterCapabilities } from '@kassandra/shared';

export async function getClusterCapabilities(client: Pick<CassandraClient, 'execute'>): Promise<ClusterCapabilities> {
  const result = await client.execute('SELECT * FROM system.local');
  const row = (result.rows?.[0] ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
  const versions = { releaseVersion: text(row['release_version']), dseVersion: text(row['dse_version']) };
  return { ...versions, sai: supportsSai(versions) };
}
