/**
 * CREATE KEYSPACE statement builder. DDL cannot use bind markers for
 * identifiers or the replication map, so the inputs are validated strictly and
 * quoted/escaped here.
 *
 * Reference: https://docs.datastax.com/en/cql-oss/3.3/cql/cql_reference/cqlCreateKeyspace.html
 */
import { CqlBuildError, replicationCql, type CreateKeyspaceRequest } from '@kassandra/shared';

// Cassandra keyspace names: alphanumeric/underscore, start with a letter,
// at most 48 characters.
const KEYSPACE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;

function invalid(message: string): Error {
  const err = new Error(message);
  (err as { status?: number }).status = 400;
  return err;
}

const quoteIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;

export function buildCreateKeyspaceCql(req: CreateKeyspaceRequest): string {
  if (!KEYSPACE_NAME.test(req.name)) {
    throw invalid(
      'Keyspace name must start with a letter, contain only letters, digits and underscores, and be at most 48 characters',
    );
  }

  // Shared with ALTER KEYSPACE (and the client's previews).
  let replication: string;
  try {
    replication = replicationCql(req);
  } catch (err) {
    if (err instanceof CqlBuildError) throw invalid(err.message);
    throw err;
  }

  return (
    `CREATE KEYSPACE ${req.ifNotExists ? 'IF NOT EXISTS ' : ''}${quoteIdent(req.name)} ` +
    `WITH REPLICATION = ${replication} ` +
    `AND DURABLE_WRITES = ${req.durableWrites ? 'true' : 'false'}`
  );
}
