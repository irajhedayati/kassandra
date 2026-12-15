/**
 * Query traces: a statement run with the driver's `traceQuery` option is
 * recorded by Cassandra in `system_traces.sessions` (one row, with the total
 * `duration`) and `system_traces.events` (one row per step), under the trace ID
 * the result reports in `info.traceId`.
 *
 * Cassandra writes those rows asynchronously, and the session's `duration` only
 * once the request is done. The driver's `metadata.getTrace()` already waits
 * for it (5 attempts, 400 ms apart) and then fails with the same error whether
 * the trace is unfinished or doesn't exist, so `readTrace()` looks at the
 * session row to tell the two apart: none means an unknown (or expired, traces
 * keep 24 hours) ID; one without a duration means the trace is not ready yet,
 * and it asks the driver once more before saying so. That is a few seconds of
 * waiting at most.
 */
import { types, type Client } from 'cassandra-driver';
import type { QueryTrace, TraceEvent, TraceLookup } from '@kassandra/shared';

/** `metadata.getTrace()` calls before answering "not ready yet" (each waits up to ~2 s in the driver). */
const TRACE_ATTEMPTS = 2;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `id` has the shape of a trace ID (a UUID). */
export function isTraceId(id: string): boolean {
  return UUID.test(id);
}

/** The parts of the driver client a trace lookup uses. */
export type TraceClient = Pick<Client, 'execute'> & { metadata: Pick<Client['metadata'], 'getTrace'> };

/**
 * The trace recorded under `id` (a UUID, see `isTraceId`), `{ ready: false }`
 * when Cassandra hasn't finished writing it, or null when there is none.
 */
export async function readTrace(client: TraceClient, id: string): Promise<TraceLookup | null> {
  const traceId = types.Uuid.fromString(id.toLowerCase());
  for (let attempt = 1; attempt <= TRACE_ATTEMPTS; attempt++) {
    try {
      const trace = await client.metadata.getTrace(traceId);
      return { ready: true, trace: toQueryTrace(id.toLowerCase(), trace) };
    } catch (err) {
      const session = await readSession(client, traceId);
      if (!session) return null;
      // The session is complete, so the lookup failed for another reason.
      if (session.duration !== null) throw err;
    }
  }
  return {
    ready: false,
    message: 'Trace not ready yet: Cassandra is still writing it. Try again in a moment.',
  };
}

/** The session row of a trace, or null when there is none. */
async function readSession(client: TraceClient, traceId: types.Uuid): Promise<{ duration: number | null } | null> {
  const result = await client.execute('SELECT duration FROM system_traces.sessions WHERE session_id = ?', [traceId], {
    prepare: true,
  });
  const row = result.rows?.[0] as { duration?: unknown } | undefined;
  if (!row) return null;
  return { duration: typeof row.duration === 'number' ? row.duration : null };
}

type DriverTrace = Awaited<ReturnType<Client['metadata']['getTrace']>>;

function toQueryTrace(id: string, trace: DriverTrace): QueryTrace {
  return {
    id,
    coordinator: text(trace.coordinator) ?? '',
    requestType: text(trace.requestType) ?? '',
    parameters: textMap(trace.parameters),
    startedAt: timestamp(trace.startedAt),
    durationMicros: Number(trace.duration),
    clientAddress: text(trace.clientAddress),
    events: (trace.events ?? []).map(
      (e): TraceEvent => ({
        id: text(e.id) ?? '',
        source: text(e.source) ?? '',
        thread: text(e.thread) ?? '',
        elapsedMicros: e.elapsed === null || e.elapsed === undefined ? null : Number(e.elapsed),
        activity: text(e.activity) ?? '',
      }),
    ),
  };
}

/** Driver values (strings, InetAddress, Uuid) as text; null for a missing one. */
function text(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

/** `parameters` is a `map<text, text>`: a Map with this app's driver options, a plain object by default. */
function textMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  const entries = value instanceof Map ? [...value.entries()] : Object.entries(value);
  return Object.fromEntries(entries.map(([k, v]) => [String(k), text(v) ?? '']));
}

/** `started_at` is a timestamp column (a Date); the driver's typings also allow a number or Long of milliseconds. */
function timestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(Number(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
