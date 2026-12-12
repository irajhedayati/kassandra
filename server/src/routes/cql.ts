/**
 * Raw CQL execution.
 *
 * Routes (mounted at /api/cql):
 *
 *   POST / → body: CqlExecRequest → QueryResponse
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
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  CONSISTENCY_LEVELS,
  SERIAL_CONSISTENCY_LEVELS,
  buildDeleteCountQuery,
  findReadOnlyViolation,
  isConditionalStatement,
  splitCqlStatements,
  toPositional,
  type ConsistencyLevel,
  type QueryResponse,
  type Row,
  type SerialConsistencyLevel,
} from '@kassandra/shared';
import { requireSession } from '../cassandra/state.js';
import { coerceByType } from '../cassandra/repository.js';
import { driverConsistency, profileConsistency } from '../cassandra/consistency.js';

export const cqlRouter = Router();

const MAX_ROWS = 100;

const ExecSchema = z.object({
  query: z.string(),
  pageSize: z.number().int().positive().optional(),
  pagingState: z.string().nullish(),
  params: z.record(z.string(), z.object({ type: z.string(), value: z.string() })).optional(),
  consistency: z
    .enum(CONSISTENCY_LEVELS, {
      error: (issue) =>
        `Unknown consistency level ${JSON.stringify(issue.input)}; use one of ${CONSISTENCY_LEVELS.join(', ')}`,
    })
    .optional(),
  serialConsistency: z
    .enum(SERIAL_CONSISTENCY_LEVELS, {
      error: (issue) =>
        `Unknown serial consistency level ${JSON.stringify(issue.input)}; use ${SERIAL_CONSISTENCY_LEVELS.join(' or ')}`,
    })
    .optional(),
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

    // `:name` parameters are rewritten to positional `?` and bound as typed
    // values via a prepared statement; never concatenated into the CQL.
    const { cql, order } = toPositional(body.query);
    const bound: unknown[] = [];
    for (const name of order) {
      const p = body.params?.[name];
      if (!p) {
        const missing: QueryResponse = { success: false, message: `Missing value for parameter :${name}` };
        res.json(missing);
        return;
      }
      try {
        bound.push(coerceByType(p.type, p.value));
      } catch (coerceErr) {
        const message = coerceErr instanceof Error ? coerceErr.message : String(coerceErr);
        const invalid: QueryResponse = { success: false, message: `Parameter :${name}: ${message}` };
        res.json(invalid);
        return;
      }
    }

    type ExecOptions = {
      prepare: boolean;
      fetchSize?: number;
      pageState?: Buffer;
      consistency?: number;
      serialConsistency?: number;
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
      };

      const rows: Row[] = Array.isArray(result.rows)
        ? result.rows.slice(0, MAX_ROWS).map((r) => normalizeRow(r))
        : [];

      const rawPageState = result.rawPageState ?? null;
      const pagingStateB64 = rawPageState
        ? Buffer.from(rawPageState).toString('base64')
        : typeof result.pageState === 'string' && result.pageState.length > 0
        ? Buffer.from(result.pageState, 'hex').toString('base64')
        : null;

      const payload: QueryResponse = {
        success: true,
        rows,
        pagingState: pagingStateB64,
        hasMorePages: pagingStateB64 !== null,
        ...levels,
      };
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
  if (v instanceof Map) {
    const obj: Record<string, Row[string]> = {};
    for (const [mk, mv] of v.entries()) {
      obj[String(mk)] = normalizeValue(mv);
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
