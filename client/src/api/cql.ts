/**
 * Typed wrapper for the raw CQL execution endpoint.
 *
 * The server returns a `QueryResponse` envelope (success | error). The
 * fetch wrapper only throws when the HTTP layer fails; application-level
 * CQL errors come back inside the envelope, so callers can render them
 * inline.
 */
import type { CqlExecRequest, QueryResponse, TraceLookup } from '@kassandra/shared';
import { apiGet, apiSend } from './client.js';

export async function execCql(req: CqlExecRequest): Promise<QueryResponse> {
  return apiSend<QueryResponse>('POST', '/api/cql', req);
}

/**
 * The trace of a statement run with `trace: true`. `{ ready: false }` while
 * Cassandra is still writing it; an unknown or expired ID throws (404).
 */
export async function fetchTrace(traceId: string): Promise<TraceLookup> {
  return apiGet<TraceLookup>(`/api/cql/traces/${encodeURIComponent(traceId)}`);
}
