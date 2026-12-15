/**
 * Row CRUD + paginated reads.
 *
 * Routes (mounted at /api/data):
 *
 *   POST   /:ks/:t/rows         → body: PaginatedReadRequest                  → QueryResponse
 *   POST   /:ks/:t/rows/insert  → body: { values: Row }                       → QueryResponse (rows: [stored row])
 *   PUT    /:ks/:t/rows         → body: { keys, updates, mapChanges? }        → QueryResponse (rows: [stored row])
 *   DELETE /:ks/:t/rows         → body: { keys }                              → QueryResponse
 *   POST   /:ks/:t/export       → body: DataExportRequest                     → file (streamed)
 *
 * All routes:
 *   - Call `requireSession()` first; the write routes call `requireWritableSession()`,
 *     which also refuses (403) while the connected profile is read-only, and
 *     refuse (400) a materialized view, which Cassandra doesn't let anyone
 *     write to (it maintains the view from its base table).
 *   - Validate the body with zod.
 *   - On success, return a QueryResponse envelope (`success: true|false`).
 *   - On unhandled error, return `{ success: false, message }` with the error's
 *     status (default 500). The shape matches QueryResponse, NOT ApiErr.
 *
 * Export reads the table page by page with the applied `filters` and writes
 * the chosen `columns` (all by default, in the given order) in `format`; see
 * `export/stream.ts`. With `withTtlWritetime`, `<column>.ttl` and
 * `<column>.writetime` follow each eligible column, as in Copy. It is a read,
 * so read-only profiles may export.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  ROW_FORMATS,
  metaColumnNames,
  supportsTtlWritetime,
  withMetaColumns,
  type QueryResponse,
  type Row,
} from '@kassandra/shared';
import { requireSession, requireWritableSession } from '../cassandra/state.js';
import { getTableSchema } from '../cassandra/schema.js';
import { getViewBaseTable } from '../cassandra/schemaObjects.js';
import { CassandraRepository } from '../cassandra/repository.js';
import { sendExportError, streamExport } from '../export/stream.js';

export const dataRouter = Router();

// ---------- zod schemas ----------

const cqlValueSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.null(),
    z.string(),
    z.number(),
    z.boolean(),
    z.array(cqlValueSchema),
    z.record(z.string(), cqlValueSchema),
  ]),
);

const rowSchema = z.record(z.string(), cqlValueSchema);

const filterConditionSchema = z.object({
  column: z.string(),
  operator: z.enum(['eq', 'contains', 'contains_key', 'map_entry_eq']),
  mapKey: z.string().optional(),
  value: z.string(),
});

const readBodySchema = z.object({
  pageSize: z.number().int().positive().max(100).default(25),
  pagingState: z.string().nullable().optional(),
  filters: z.array(filterConditionSchema).optional(),
  withTtlWritetime: z.boolean().optional(),
});

const exportBodySchema = z.object({
  format: z.enum(ROW_FORMATS),
  columns: z.array(z.string()).min(1).optional(),
  filters: z.array(filterConditionSchema).optional(),
  withTtlWritetime: z.boolean().optional(),
  maxRows: z.number().int().positive().optional(),
});

const insertBodySchema = z.object({
  values: rowSchema,
});

const updateBodySchema = z.object({
  keys: rowSchema,
  updates: rowSchema,
  mapChanges: z
    .record(
      z.string(),
      z.object({ set: z.record(z.string(), z.string()), deleted: z.array(z.string()) }),
    )
    .optional(),
});

const deleteBodySchema = z.object({
  keys: rowSchema,
});

// ---------- helpers ----------

function paramsKsT(req: Request): { keyspace: string; table: string } {
  const keyspace = String(req.params['keyspace'] ?? '');
  const table = String(req.params['table'] ?? '');
  if (!keyspace || !table) {
    const err = new Error('Missing keyspace or table in path.');
    (err as { status?: number }).status = 400;
    throw err;
  }
  return { keyspace, table };
}

/**
 * Run an async route handler, sending the resolved QueryResponse as JSON.
 * On error, send `{ success: false, message }` (NOT ApiErr) with the
 * appropriate status code, so the client sees a consistent envelope.
 */
function runQuery(
  handler: (req: Request) => Promise<QueryResponse>,
): (req: Request, res: Response) => Promise<void> {
  return async (req, res) => {
    try {
      const result = await handler(req);
      const status = result.success ? 200 : 400;
      res.status(status).json(result);
    } catch (err) {
      const status =
        typeof (err as { status?: unknown }).status === 'number'
          ? (err as { status: number }).status
          : 500;
      const message = err instanceof Error ? err.message : String(err);
      if (status >= 500) console.error('[kassandra] data route error', err);
      const body: QueryResponse = { success: false, message };
      res.status(status).json(body);
    }
  };
}

/** Throws a 400 when `keyspace.table` is a materialized view. */
async function refuseView(
  client: Parameters<typeof getViewBaseTable>[0],
  keyspace: string,
  table: string,
  action: string,
): Promise<void> {
  const base = await getViewBaseTable(client, keyspace, table);
  if (base === null) return;
  const message = `${action} is not possible in ${keyspace}.${table}: it is a materialized view, which Cassandra keeps in sync with its base table ${keyspace}.${base}. Write to ${base} instead.`;
  throw Object.assign(new Error(message), { status: 400 });
}

// ---------- routes ----------

dataRouter.post(
  '/:keyspace/:table/rows',
  runQuery(async (req) => {
    const { keyspace, table } = paramsKsT(req);
    const body = readBodySchema.parse(req.body ?? {});
    const ctx = requireSession();
    const schema = await getTableSchema(ctx.client, keyspace, table);
    const repo = new CassandraRepository(ctx.client);
    return repo.readRows(schema, {
      pageSize: body.pageSize,
      pagingState: body.pagingState ?? null,
      filters: body.filters ?? [],
      withTtlWritetime: body.withTtlWritetime ?? false,
    });
  }),
);

dataRouter.post(
  '/:keyspace/:table/rows/insert',
  runQuery(async (req) => {
    const { keyspace, table } = paramsKsT(req);
    const body = insertBodySchema.parse(req.body ?? {});
    const ctx = requireWritableSession('Inserting rows');
    await refuseView(ctx.client, keyspace, table, 'Inserting rows');
    const schema = await getTableSchema(ctx.client, keyspace, table);
    const repo = new CassandraRepository(ctx.client);
    const out = await repo.insertRow(schema, body.values as Row);
    // Return the stored row so the client can show exactly what was written.
    const row = out.keys ? await repo.readRowByKeys(schema, out.keys) : null;
    return {
      success: true,
      rows: row ? [row] : [],
      pagingState: null,
      hasMorePages: false,
      message: out.message ?? 'Row inserted.',
    };
  }),
);

dataRouter.put(
  '/:keyspace/:table/rows',
  runQuery(async (req) => {
    const { keyspace, table } = paramsKsT(req);
    const body = updateBodySchema.parse(req.body ?? {});
    const ctx = requireWritableSession('Updating rows');
    await refuseView(ctx.client, keyspace, table, 'Updating rows');
    const schema = await getTableSchema(ctx.client, keyspace, table);
    const repo = new CassandraRepository(ctx.client);
    const out = await repo.updateRow(
      schema,
      body.keys as Row,
      body.updates as Row,
      body.mapChanges,
    );
    const row = out.keys ? await repo.readRowByKeys(schema, out.keys) : null;
    return {
      success: true,
      rows: row ? [row] : [],
      pagingState: null,
      hasMorePages: false,
      message: out.message ?? 'Row updated.',
    };
  }),
);

dataRouter.delete(
  '/:keyspace/:table/rows',
  runQuery(async (req) => {
    const { keyspace, table } = paramsKsT(req);
    const body = deleteBodySchema.parse(req.body ?? {});
    const ctx = requireWritableSession('Deleting rows');
    await refuseView(ctx.client, keyspace, table, 'Deleting rows');
    const schema = await getTableSchema(ctx.client, keyspace, table);
    const repo = new CassandraRepository(ctx.client);
    const out = await repo.deleteRow(schema, body.keys as Row);
    return {
      success: true,
      rows: [],
      pagingState: null,
      hasMorePages: false,
      message: out.message ?? 'Row deleted.',
    };
  }),
);

dataRouter.post('/:keyspace/:table/export', async (req, res) => {
  try {
    const { keyspace, table } = paramsKsT(req);
    const parsed = exportBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const message = issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid request';
      throw Object.assign(new Error(message), { status: 400 });
    }
    const body = parsed.data;
    const ctx = requireSession();
    const schema = await getTableSchema(ctx.client, keyspace, table);

    const columns = body.columns ?? schema.columns.map((c) => c.name);
    const unknown = columns.find((name) => !schema.columns.some((c) => c.name === name));
    if (unknown !== undefined) {
      throw Object.assign(new Error(`Unknown column: ${unknown}`), { status: 400 });
    }
    const eligible = body.withTtlWritetime
      ? new Set(schema.columns.filter((c) => supportsTtlWritetime(c) && columns.includes(c.name)).map((c) => c.name))
      : new Set<string>();
    const header = metaColumnNames(columns, eligible);

    const repo = new CassandraRepository(ctx.client);
    await streamExport(res, {
      format: body.format,
      baseName: `${keyspace}.${table}`,
      ...(body.maxRows === undefined ? {} : { maxRows: body.maxRows }),
      fetchPage: async (pagingState, fetchSize) => {
        const result = await repo.readRows(schema, {
          pageSize: fetchSize,
          pagingState,
          filters: body.filters ?? [],
          withTtlWritetime: eligible.size > 0,
        });
        const out = withMetaColumns(columns, result.rows, eligible, (_row, i) => result.meta?.[i]);
        return { columns: header, rows: out.rows, pagingState: result.pagingState };
      },
    });
  } catch (err) {
    sendExportError(res, err);
  }
});
