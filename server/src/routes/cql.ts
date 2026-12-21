/**
 * Raw CQL execution.
 *
 * Routes (mounted at /api/cql):
 *
 *   POST /       → body: CqlExecRequest   → QueryResponse
 *   POST /export → body: CqlExportRequest → file (streamed)
 *   GET /traces/:id → ApiOk<TraceLookup>; 404 for an unknown trace ID
 *
 * Mirrors `legacy/src/database/connection.py:execute_cql`. Empty query
 * yields a success envelope with rows=[] and message='Empty query'.
 *
 * While the connected profile is read-only, a request containing any statement
 * other than SELECT, USE or LIST is refused as a whole (403, `success: false`);
 * see `findReadOnlyViolation` in @kassandra/shared.
 *
 * `consistency` overrides the profile's level for the statement (without it the
 * profile's applies, as set on the connection); `serialConsistency` (SERIAL or
 * LOCAL_SERIAL) is passed only for conditional statements (`... IF ...`). The
 * response reports the levels used. An invalid body is a 400 (`success: false`).
 *
 * `trace: true` runs the statement with tracing on (the driver's `traceQuery`)
 * and the response carries the trace ID; `GET /traces/:id` then reads the trace
 * from `system_traces`, waiting a few seconds for Cassandra to finish writing
 * it and answering `{ ready: false }` if it still hasn't (see
 * `cassandra/trace.ts`). Without `trace`, nothing is traced.
 *
 * Export runs exactly one SELECT (anything else is a 400, so it is allowed on
 * read-only profiles) and follows its paging to the end or `maxRows`, writing
 * each page to the file as it arrives; see `export/stream.ts`.
 */
import { Router } from 'express';
import { types } from 'cassandra-driver';
import { z } from 'zod';
import {
  CONSISTENCY_LEVELS,
  ROW_FORMATS,
  SERIAL_CONSISTENCY_LEVELS,
  buildDeleteCountQuery,
  findReadOnlyViolation,
  isConditionalStatement,
  splitCqlStatements,
  toPositional,
  type ApiOk,
  type ConsistencyLevel,
  type QueryResponse,
  type Row,
  type SerialConsistencyLevel,
  type TraceLookup,
} from '@kassandra/shared';
import { requireSession } from '../cassandra/state.js';
import { coerceByType } from '../cassandra/repository.js';
import { driverConsistency, profileConsistency } from '../cassandra/consistency.js';
import { isTraceId, readTrace } from '../cassandra/trace.js';
import { selectBaseName, sendExportError, streamExport } from '../export/stream.js';

export const cqlRouter = Router();

const MAX_ROWS = 100;

const paramsSchema = z.record(z.string(), z.object({ type: z.string(), value: z.string() })).optional();
const consistencySchema = z
  .enum(CONSISTENCY_LEVELS, {
    error: (issue) =>
      `Unknown consistency level ${JSON.stringify(issue.input)}; use one of ${CONSISTENCY_LEVELS.join(', ')}`,
  })
  .optional();

const ExecSchema = z.object({
  query: z.string(),
  pageSize: z.number().int().positive().optional(),
  pagingState: z.string().nullish(),
  params: paramsSchema,
  consistency: consistencySchema,
  serialConsistency: z
    .enum(SERIAL_CONSISTENCY_LEVELS, {
      error: (issue) =>
        `Unknown serial consistency level ${JSON.stringify(issue.input)}; use ${SERIAL_CONSISTENCY_LEVELS.join(' or ')}`,
    })
    .optional(),
  trace: z.boolean().optional(),
});

const ExportSchema = z.object({
  query: z.string(),
  params: paramsSchema,
  consistency: consistencySchema,
  format: z.enum(ROW_FORMATS),
  maxRows: z.number().int().positive().optional(),
});

/** The first problem with a request body, as one line. */
function describeIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'Invalid request';
  const field = issue.path.join('.');
  return field && !issue.message.startsWith('Unknown') ? `${field}: ${issue.message}` : issue.message;
}

cqlRouter.post('/', async (req, res, next) => {
  try {
    const parsedBody = ExecSchema.safeParse(req.body);
    if (!parsedBody.success) {
      const invalid: QueryResponse = { success: false, message: describeIssue(parsedBody.error) };
      res.status(400).json(invalid);
      return;
    }
    const body = parsedBody.data;
    const ctx = requireSession();

    const trimmed = body.query.trim();
    if (trimmed.length === 0) {
      const empty: QueryResponse = {
        success: true,
        rows: [],
        pagingState: null,
        hasMorePages: false,
        message: 'Empty query',
      };
      res.json(empty);
      return;
    }

    if (ctx.profile.read_only) {
      const violation = findReadOnlyViolation(body.query);
      if (violation) {
        const refused: QueryResponse = { success: false, message: violation.message };
        res.status(403).json(refused);
        return;
      }
    }

    const binding = bindParams(body.query, body.params);
    if ('message' in binding) {
      const invalid: QueryResponse = { success: false, message: binding.message };
      res.json(invalid);
      return;
    }
    const { cql, bound, order } = binding;

    type ExecOptions = {
      prepare: boolean;
      fetchSize?: number;
      pageState?: Buffer;
      consistency?: number;
      serialConsistency?: number;
      traceQuery?: boolean;
    };
    const options: ExecOptions = { prepare: order.length > 0 };
    // Without an override the connection's default execution profile (the
    // profile's level) applies, as before.
    const consistency: ConsistencyLevel = body.consistency ?? profileConsistency(ctx.profile);
    if (body.consistency) options.consistency = driverConsistency(body.consistency);
    // Serial consistency only means something for a Paxos round; Cassandra
    // uses SERIAL when the request doesn't set one.
    const conditional = isConditionalStatement(cql);
    let serialConsistency: SerialConsistencyLevel | undefined;
    if (conditional) {
      serialConsistency = body.serialConsistency ?? 'SERIAL';
      if (body.serialConsistency) options.serialConsistency = driverConsistency(body.serialConsistency);
    }
    const levels = { consistency, ...(serialConsistency ? { serialConsistency } : {}) };
    // Always cap the page so a huge result set can't overwhelm the UI.
    options.fetchSize = Math.min(body.pageSize ?? MAX_ROWS, MAX_ROWS);
    if (body.pagingState) {
      options.pageState = Buffer.from(body.pagingState, 'base64');
    }
    // Only the statement itself; the DELETE row count below isn't traced.
    if (body.trace) options.traceQuery = true;

    const command = splitCqlStatements(cql)[0]?.command;
    // Cassandra doesn't report how many rows a DELETE removed, so count what
    // its WHERE clause matches first. Best effort: a failed count must not
    // stop the delete itself.
    let deleteCount: { count: number; unit: 'row' | 'cell' } | undefined;
    if (command === 'DELETE') {
      deleteCount = await countDeleteTargets(ctx.client, cql, bound, options.consistency);
    }

    try {
      // cassandra-driver's `execute` accepts (query, params, options).
      // Raw CQL carries no bind values unless `:name` parameters were used.
      const result = (await ctx.client.execute(cql, bound, options)) as {
        rows?: unknown[];
        pageState?: string | Buffer | null;
        rawPageState?: Buffer | null;
        info?: { traceId?: { toString(): string } | null };
      };

      const rows: Row[] = Array.isArray(result.rows)
        ? result.rows.slice(0, MAX_ROWS).map((r) => normalizeRow(r))
        : [];

      const pagingStateB64 = pagingStateOf(result);

      const payload: QueryResponse = {
        success: true,
        rows,
        pagingState: pagingStateB64,
        hasMorePages: pagingStateB64 !== null,
        ...levels,
      };
      const traceId = body.trace ? result.info?.traceId : undefined;
      if (traceId) payload.traceId = traceId.toString();
      // Lightweight transactions (IF ...) answer with a single [applied] row.
      const applied = rows.length === 1 ? rows[0]?.['[applied]'] : undefined;
      if (typeof applied === 'boolean') payload.applied = applied;
      if (payload.applied !== false) {
        if (command === 'INSERT') payload.affected = { count: 1, unit: 'row' };
        else if (deleteCount) payload.affected = deleteCount;
      }
      res.json(payload);
    } catch (execErr) {
      const message = execErr instanceof Error ? execErr.message : String(execErr);
      const payload: QueryResponse = { success: false, message, ...levels };
      res.json(payload);
    }
  } catch (err) {
    next(err);
  }
});

type Params = Record<string, { type: string; value: string }> | undefined;

/**
 * `:name` parameters are rewritten to positional `?` and bound as typed
 * values via a prepared statement; never concatenated into the CQL.
 */
function bindParams(
  query: string,
  params: Params,
): { cql: string; bound: unknown[]; order: string[] } | { message: string } {
  const { cql, order } = toPositional(query);
  const bound: unknown[] = [];
  for (const name of order) {
    const p = params?.[name];
    if (!p) return { message: `Missing value for parameter :${name}` };
    try {
      bound.push(coerceByType(p.type, p.value));
    } catch (coerceErr) {
      const message = coerceErr instanceof Error ? coerceErr.message : String(coerceErr);
      return { message: `Parameter :${name}: ${message}` };
    }
  }
  return { cql, bound, order };
}

/** The driver's paging state of a result, base64-encoded, or null after the last page. */
function pagingStateOf(result: { pageState?: string | Buffer | null; rawPageState?: Buffer | null }): string | null {
  const rawPageState = result.rawPageState ?? null;
  if (rawPageState) return Buffer.from(rawPageState).toString('base64');
  if (typeof result.pageState === 'string' && result.pageState.length > 0) {
    return Buffer.from(result.pageState, 'hex').toString('base64');
  }
  return null;
}

const badRequest = (message: string) => Object.assign(new Error(message), { status: 400 });

cqlRouter.get('/traces/:id', async (req, res, next) => {
  try {
    const ctx = requireSession();
    const id = req.params.id;
    if (!isTraceId(id)) throw badRequest(`Invalid trace ID ${JSON.stringify(id)}; expected a UUID`);
    const lookup = await readTrace(ctx.client, id);
    if (!lookup) {
      throw Object.assign(new Error(`No trace ${id}: unknown ID, or older than Cassandra keeps traces (24 hours)`), {
        status: 404,
      });
    }
    const ok: ApiOk<TraceLookup> = { ok: true, data: lookup };
    res.json(ok);
  } catch (err) {
    next(err);
  }
});

cqlRouter.post('/export', async (req, res) => {
  try {
    const parsedBody = ExportSchema.safeParse(req.body);
    if (!parsedBody.success) throw badRequest(describeIssue(parsedBody.error));
    const body = parsedBody.data;
    const ctx = requireSession();

    // Only a SELECT reads rows; refusing anything else also keeps read-only
    // profiles read-only without a separate check.
    const statements = splitCqlStatements(body.query);
    if (statements.length !== 1 || statements[0]!.command !== 'SELECT') {
      throw badRequest('Only a single SELECT statement can be exported.');
    }

    const binding = bindParams(statements[0]!.text, body.params);
    if ('message' in binding) throw badRequest(binding.message);
    const { cql, bound, order } = binding;
    const consistency = body.consistency ? driverConsistency(body.consistency) : undefined;

    await streamExport(res, {
      format: body.format,
      baseName: selectBaseName(cql, ctx.keyspace),
      ...(body.maxRows === undefined ? {} : { maxRows: body.maxRows }),
      fetchPage: async (pagingState, fetchSize) => {
        const result = (await ctx.client.execute(cql, bound, {
          prepare: order.length > 0,
          fetchSize,
          ...(pagingState ? { pageState: Buffer.from(pagingState, 'base64') } : {}),
          ...(consistency === undefined ? {} : { consistency }),
        })) as {
          rows?: unknown[];
          columns?: { name: string }[] | null;
          pageState?: string | Buffer | null;
          rawPageState?: Buffer | null;
        };
        const rows = Array.isArray(result.rows) ? result.rows.map((r) => normalizeRow(r)) : [];
        // The result's column list holds even when the page is empty.
        const columns = result.columns?.map((c) => c.name) ?? Object.keys(rows[0] ?? {});
        return { columns, rows, pagingState: pagingStateOf(result) };
      },
    });
  } catch (err) {
    sendExportError(res, err);
  }
});

/** Counts at the DELETE's own consistency (`consistency` unset: the profile's). */
async function countDeleteTargets(
  client: {
    execute: (q: string, p: unknown[], o: { prepare: boolean; consistency?: number }) => Promise<{ rows?: unknown[] }>;
  },
  cql: string,
  bound: unknown[],
  consistency: number | undefined,
): Promise<{ count: number; unit: 'row' | 'cell' } | undefined> {
  const plan = buildDeleteCountQuery(cql);
  if (!plan) return undefined;
  try {
    const params = bound.slice(plan.skipParams, plan.skipParams + plan.takeParams);
    const res = await client.execute(plan.cql, params, {
      prepare: params.length > 0,
      ...(consistency === undefined ? {} : { consistency }),
    });
    const raw = (res.rows?.[0] as { count?: { toString(): string } } | undefined)?.count;
    const rowCount = Number(raw?.toString());
    if (!Number.isFinite(rowCount)) return undefined;
    return plan.cells === null
      ? { count: rowCount, unit: 'row' }
      : { count: rowCount * plan.cells, unit: 'cell' };
  } catch {
    return undefined;
  }
}

/**
 * cassandra-driver returns rows as objects keyed by column name. Normalize
 * any non-JSON-serializable values (Buffer, BigInt, Date, Long, etc.) into
 * plain JSON-friendly forms so the wire payload conforms to `Row`.
 */
function normalizeRow(row: unknown): Row {
  if (row === null || typeof row !== 'object') {
    return {};
  }
  const out: Row = {};
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
    out[k] = normalizeValue(v);
  }
  return out;
}

function normalizeValue(v: unknown): Row[string] {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return v.toString('hex');
  if (Array.isArray(v)) return v.map((x) => normalizeValue(x));
  if (v instanceof Set) return Array.from(v).map((x) => normalizeValue(x));
  // A tuple as the array of its elements; its toString() drops the quotes.
  if (v instanceof types.Tuple) return v.elements.map((x: unknown) => normalizeValue(x));
  if (v instanceof Map) {
    // Keys are written like values (a timestamp as ISO, a blob as hex, a frozen collection as JSON).
    const obj: Record<string, Row[string]> = {};
    for (const [mk, mv] of v.entries()) {
      const key = normalizeValue(mk);
      obj[typeof key === 'string' ? key : JSON.stringify(key)] = normalizeValue(mv);
    }
    return obj;
  }
  if (typeof v === 'object') {
    // Driver-specific types (Long, BigDecimal, InetAddress, LocalDate,
    // LocalTime, TimeUuid, Uuid, Duration) all expose `toString()`.
    const obj = v as { toString?: () => string };
    if (typeof obj.toString === 'function' && obj.toString !== Object.prototype.toString) {
      return obj.toString();
    }
    const plain: Record<string, Row[string]> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      plain[k] = normalizeValue(val);
    }
    return plain;
  }
  return String(v);
}
