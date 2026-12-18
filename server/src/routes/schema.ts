/**
 * Schema introspection over Cassandra system_schema tables.
 *
 * Routes (mounted at /api/schema):
 *
 *   GET /keyspaces                          → ApiOk<KeyspaceList>
 *   POST /keyspaces                         → CREATE KEYSPACE; ApiOk<{ keyspace }>
 *   GET /keyspaces/:ks/tables               → ApiOk<TableList>: tables and materialized views
 *   POST /keyspaces/:ks/tables              → CREATE TABLE; ApiOk<{ table }>
 *   GET /keyspaces/:ks/tables/:t            → ApiOk<TableSchema>, with the table's indexes and views
 *                                             (and `view`, its definition, when :t is a materialized view;
 *                                             `options`, the current table options, when it is a table)
 *   GET /keyspaces/:ks/objects              → ApiOk<KeyspaceObjects>: replication, views, types (with the
 *                                             tables using them), functions, aggregates
 *   GET /keyspaces/:ks/cql                  → ApiOk<SchemaCql>, the CREATE KEYSPACE statement
 *   GET /keyspaces/:ks/tables/:t/cql        → ApiOk<SchemaCql>, CREATE TABLE plus its CREATE INDEX statements
 *
 *   PATCH  /keyspaces/:ks                   → ALTER KEYSPACE (AlterKeyspaceRequest); ApiOk<SchemaChangeResult>
 *   DELETE /keyspaces/:ks[?ifExists=true]   → DROP KEYSPACE; ApiOk<SchemaChangeResult>
 *   PATCH  /keyspaces/:ks/tables/:t         → ALTER TABLE (AlterTableRequest), one statement per change
 *   POST   /keyspaces/:ks/tables/:t/truncate → TRUNCATE TABLE
 *   DELETE /keyspaces/:ks/tables/:t[?ifExists=true] → DROP TABLE
 *   POST   /keyspaces/:ks/tables/:t/indexes → CREATE INDEX (CreateIndexRequest; SAI only where supported)
 *   DELETE /keyspaces/:ks/tables/:t/indexes/:name[?ifExists=true] → DROP INDEX of the table's index only
 *                                             (404 if it has none of that name; with ifExists, nothing is run)
 *   GET    /capabilities                    → ApiOk<ClusterCapabilities>: release / DSE version, SAI support
 *
 * The cql routes and /objects answer 404 when the keyspace or table doesn't
 * exist. `/tables/:t/cql` also takes a materialized view (CREATE MATERIALIZED VIEW).
 *
 * The POST, PATCH and DELETE routes are refused (403) while the connected
 * profile is read-only; the schema changes also for system keyspaces (403).
 * An invalid change is a 400 with the builder's message (see
 * shared/src/schema-changes.ts). The statements of a change run in order,
 * stopping at the first that fails, and the nodes are given time to agree on
 * the new schema (cassandra/schemaChange.ts); the result reports each
 * statement, and `success: false` with Cassandra's error when one failed.
 *
 * Schema changes keep Kassandra's own data in step, for the connected
 * profile: dropping a table deletes its column metadata, dropping or renaming
 * a column drops or moves that column's, and dropping a keyspace removes it
 * from the favorites and deletes its tables' metadata.
 *
 * Owns: src/cassandra/schema.ts, src/cassandra/describe.ts, src/cassandra/schemaObjects.ts.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import {
  CqlBuildError,
  buildAlterKeyspaceCql,
  buildAlterTableCql,
  buildCreateIndexCql,
  buildCreateTableCql,
  buildDropIndexCql,
  buildDropKeyspaceCql,
  buildDropTableCql,
  buildTruncateTableCql,
  isSystemKeyspace,
} from '@kassandra/shared';
import type {
  AlterTableChange,
  ApiOk,
  ClusterCapabilities,
  CreateIndexRequest,
  SchemaChangeResult,
  CreateKeyspaceRequest,
  CreateTableRequest,
  KeyspaceList,
  KeyspaceObjects,
  SchemaCql,
  TableList,
  TableSchema,
} from '@kassandra/shared';
import { buildCreateKeyspaceCql } from '../cassandra/keyspace.js';
import { describeKeyspace, describeTable } from '../cassandra/describe.js';
import {
  getKeyspaceObjects,
  getTableIndexes,
  getTableOptions,
  getViewNames,
  getViewsOf,
} from '../cassandra/schemaObjects.js';
import { requireSession, requireWritableSession } from '../cassandra/state.js';
import { runSchemaChange } from '../cassandra/schemaChange.js';
import { getClusterCapabilities } from '../cassandra/cluster.js';
import {
  deleteColumnMetadata,
  deleteTableMetadata,
  forgetKeyspace,
  renameColumnMetadata,
} from '../config/store.js';
import {
  getKeyspaces,
  getTables,
  getTableSchema,
} from '../cassandra/schema.js';

export const schemaRouter = Router();

// Express 5 types route params as `string | string[] | undefined` (repeated
// path segments produce arrays). None of these routes use repeated segments,
// so an array value would indicate malformed input; treat it like "missing".
function requireStringParam(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string' || value === '') {
    const err = new Error(`Missing ${name} parameter`);
    (err as { status?: number }).status = 400;
    throw err;
  }
  return value;
}

schemaRouter.get(
  '/keyspaces',
  async (_req: Request, res: Response<ApiOk<KeyspaceList>>, next: NextFunction) => {
    try {
      const ctx = requireSession();
      const keyspaces = await getKeyspaces(ctx.client);
      res.json({ ok: true, data: { keyspaces } });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.post(
  '/keyspaces',
  async (
    req: Request,
    res: Response<ApiOk<{ keyspace: string }>>,
    next: NextFunction,
  ) => {
    try {
      const ctx = requireWritableSession('Creating keyspaces');
      const body = req.body as CreateKeyspaceRequest;
      const cql = buildCreateKeyspaceCql(body);
      await ctx.client.execute(cql);
      res.json({ ok: true, data: { keyspace: body.name } });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.get(
  '/keyspaces/:keyspace/tables',
  async (req: Request, res: Response<ApiOk<TableList>>, next: NextFunction) => {
    try {
      const ctx = requireSession();
      const keyspace = requireStringParam(req, 'keyspace');
      const [tables, views] = await Promise.all([getTables(ctx.client, keyspace), getViewNames(ctx.client, keyspace)]);
      res.json({ ok: true, data: { tables, views } });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.post(
  '/keyspaces/:keyspace/tables',
  async (req: Request, res: Response<ApiOk<{ table: string }>>, next: NextFunction) => {
    try {
      const ctx = requireWritableSession('Creating tables');
      const keyspace = requireStringParam(req, 'keyspace');
      const body = { ...(req.body as CreateTableRequest), keyspace };
      let cql: string;
      try {
        cql = buildCreateTableCql(body);
      } catch (err) {
        if (err instanceof CqlBuildError) (err as { status?: number }).status = 400;
        throw err;
      }
      await ctx.client.execute(cql);
      res.json({ ok: true, data: { table: body.name } });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.get(
  '/keyspaces/:keyspace/tables/:table',
  async (req: Request, res: Response<ApiOk<TableSchema>>, next: NextFunction) => {
    try {
      const ctx = requireSession();
      const keyspace = requireStringParam(req, 'keyspace');
      const table = requireStringParam(req, 'table');
      const [schema, indexes, { views, view }, options] = await Promise.all([
        getTableSchema(ctx.client, keyspace, table),
        getTableIndexes(ctx.client, keyspace, table),
        getViewsOf(ctx.client, keyspace, table),
        getTableOptions(ctx.client, keyspace, table),
      ]);
      res.json({
        ok: true,
        data: { ...schema, indexes, views, ...(view ? { view } : {}), ...(options ? { options } : {}) },
      });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.get(
  '/keyspaces/:keyspace/objects',
  async (req: Request, res: Response<ApiOk<KeyspaceObjects>>, next: NextFunction) => {
    try {
      const ctx = requireSession();
      const keyspace = requireStringParam(req, 'keyspace');
      const objects = await getKeyspaceObjects(ctx.client, keyspace);
      if (!objects) throw Object.assign(new Error(`Keyspace ${keyspace} not found.`), { status: 404 });
      res.json({ ok: true, data: objects });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.get(
  '/keyspaces/:keyspace/cql',
  async (req: Request, res: Response<ApiOk<SchemaCql>>, next: NextFunction) => {
    try {
      const ctx = requireSession();
      const keyspace = requireStringParam(req, 'keyspace');
      res.json({ ok: true, data: { cql: await describeKeyspace(ctx.client, keyspace) } });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.get(
  '/keyspaces/:keyspace/tables/:table/cql',
  async (req: Request, res: Response<ApiOk<SchemaCql>>, next: NextFunction) => {
    try {
      const ctx = requireSession();
      const keyspace = requireStringParam(req, 'keyspace');
      const table = requireStringParam(req, 'table');
      res.json({ ok: true, data: { cql: await describeTable(ctx.client, keyspace, table) } });
    } catch (err) {
      next(err);
    }
  },
);

// ---------- schema changes ----------

const withStatus = (err: Error, status: number) => Object.assign(err, { status });

/** A builder's CqlBuildError as a 400; anything else unchanged. */
function build<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof CqlBuildError) throw withStatus(err, 400);
    throw err;
  }
}

/** The first problem with a request body, as a 400. */
function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue?.path.join('.');
  throw withStatus(new Error(issue ? `${field ? `${field}: ` : ''}${issue.message}` : 'Invalid request'), 400);
}

/** The session, for a change to `keyspace`: 403 for a read-only profile or a system keyspace. */
function requireSchemaChange(action: string, keyspace: string) {
  const ctx = requireWritableSession(action);
  if (isSystemKeyspace(keyspace)) {
    throw withStatus(new Error(`${keyspace} is one of Cassandra's system keyspaces, which Kassandra doesn't change.`), 403);
  }
  return ctx;
}

const ifExists = (req: Request) => req.query['ifExists'] === 'true';

const replicationSchema = z.object({
  strategy: z.enum(['SimpleStrategy', 'NetworkTopologyStrategy']),
  replicationFactor: z.number().optional(),
  datacenters: z.record(z.string(), z.number()).optional(),
});

const alterKeyspaceSchema = z.object({
  replication: replicationSchema.optional(),
  durableWrites: z.boolean().optional(),
});

const optionChangesSchema = z.object({
  comment: z.string().optional(),
  defaultTimeToLive: z.number().optional(),
  gcGraceSeconds: z.number().optional(),
  compaction: z.enum(['SizeTieredCompactionStrategy', 'LeveledCompactionStrategy', 'TimeWindowCompactionStrategy']).optional(),
  compression: z.enum(['LZ4Compressor', 'SnappyCompressor', 'DeflateCompressor', 'none']).optional(),
  caching: z
    .object({ keys: z.enum(['ALL', 'NONE']), rowsPerPartition: z.union([z.enum(['ALL', 'NONE']), z.number()]) })
    .optional(),
});

const alterTableSchema = z.object({
  changes: z.array(
    z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('add_column'), name: z.string(), type: z.string(), static: z.boolean().optional() }),
      z.object({ kind: z.literal('drop_column'), name: z.string() }),
      z.object({ kind: z.literal('rename_column'), from: z.string(), to: z.string() }),
      z.object({ kind: z.literal('options'), options: optionChangesSchema }),
    ]),
  ),
});

/** The table's schema with its indexes and views, as the ALTER / TRUNCATE / DROP builders check it. */
async function tableForChange(client: Parameters<typeof getTableSchema>[0], keyspace: string, table: string) {
  const [schema, indexes, { views, view }] = await Promise.all([
    getTableSchema(client, keyspace, table),
    getTableIndexes(client, keyspace, table),
    getViewsOf(client, keyspace, table),
  ]);
  return { ...schema, indexes, views, ...(view ? { view } : {}) } satisfies TableSchema;
}

schemaRouter.patch(
  '/keyspaces/:keyspace',
  async (req: Request, res: Response<ApiOk<SchemaChangeResult>>, next: NextFunction) => {
    try {
      const keyspace = requireStringParam(req, 'keyspace');
      const ctx = requireSchemaChange('Altering keyspaces', keyspace);
      const body = parseBody(alterKeyspaceSchema, req.body);
      const cql = build(() => buildAlterKeyspaceCql(keyspace, body));
      res.json({ ok: true, data: await runSchemaChange(ctx.client, [cql]) });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.delete(
  '/keyspaces/:keyspace',
  async (req: Request, res: Response<ApiOk<SchemaChangeResult>>, next: NextFunction) => {
    try {
      const keyspace = requireStringParam(req, 'keyspace');
      const ctx = requireSchemaChange('Dropping keyspaces', keyspace);
      const cql = build(() => buildDropKeyspaceCql(keyspace, { ifExists: ifExists(req) }));
      const result = await runSchemaChange(ctx.client, [cql], () => forgetKeyspace(ctx.profile.name, keyspace));
      res.json({ ok: true, data: result });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.patch(
  '/keyspaces/:keyspace/tables/:table',
  async (req: Request, res: Response<ApiOk<SchemaChangeResult>>, next: NextFunction) => {
    try {
      const keyspace = requireStringParam(req, 'keyspace');
      const table = requireStringParam(req, 'table');
      const ctx = requireSchemaChange('Altering tables', keyspace);
      const { changes } = parseBody(alterTableSchema, req.body) as { changes: AlterTableChange[] };
      const schema = await tableForChange(ctx.client, keyspace, table);
      if (schema.columns.length === 0) throw withStatus(new Error(`Table ${keyspace}.${table} not found.`), 404);
      const statements = build(() => buildAlterTableCql(schema, changes));
      const result = await runSchemaChange(ctx.client, statements, async (i) => {
        const change = changes[i]!;
        if (change.kind === 'drop_column') await deleteColumnMetadata(ctx.profile.name, keyspace, table, change.name);
        if (change.kind === 'rename_column') {
          await renameColumnMetadata(ctx.profile.name, keyspace, table, change.from, change.to);
        }
      });
      res.json({ ok: true, data: result });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.post(
  '/keyspaces/:keyspace/tables/:table/truncate',
  async (req: Request, res: Response<ApiOk<SchemaChangeResult>>, next: NextFunction) => {
    try {
      const keyspace = requireStringParam(req, 'keyspace');
      const table = requireStringParam(req, 'table');
      const ctx = requireSchemaChange('Truncating tables', keyspace);
      const schema = await tableForChange(ctx.client, keyspace, table);
      const cql = build(() => buildTruncateTableCql(keyspace, table, schema));
      res.json({ ok: true, data: await runSchemaChange(ctx.client, [cql]) });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.delete(
  '/keyspaces/:keyspace/tables/:table',
  async (req: Request, res: Response<ApiOk<SchemaChangeResult>>, next: NextFunction) => {
    try {
      const keyspace = requireStringParam(req, 'keyspace');
      const table = requireStringParam(req, 'table');
      const ctx = requireSchemaChange('Dropping tables', keyspace);
      const schema = await tableForChange(ctx.client, keyspace, table);
      const cql = build(() => buildDropTableCql(keyspace, table, { ifExists: ifExists(req) }, schema));
      const result = await runSchemaChange(ctx.client, [cql], () =>
        deleteTableMetadata(ctx.profile.name, keyspace, table),
      );
      res.json({ ok: true, data: result });
    } catch (err) {
      next(err);
    }
  },
);

const createIndexSchema = z.object({
  column: z.string(),
  target: z.enum(['column', 'keys', 'values', 'entries', 'full']).optional(),
  kind: z.enum(['secondary', 'sai']),
  name: z.string().optional(),
  ifNotExists: z.boolean().optional(),
});

schemaRouter.get(
  '/capabilities',
  async (_req: Request, res: Response<ApiOk<ClusterCapabilities>>, next: NextFunction) => {
    try {
      const ctx = requireSession();
      res.json({ ok: true, data: await getClusterCapabilities(ctx.client) });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.post(
  '/keyspaces/:keyspace/tables/:table/indexes',
  async (req: Request, res: Response<ApiOk<SchemaChangeResult>>, next: NextFunction) => {
    try {
      const keyspace = requireStringParam(req, 'keyspace');
      const table = requireStringParam(req, 'table');
      const ctx = requireSchemaChange('Creating indexes', keyspace);
      const body = parseBody(createIndexSchema, req.body) as CreateIndexRequest;
      const schema = await tableForChange(ctx.client, keyspace, table);
      if (schema.columns.length === 0) throw withStatus(new Error(`Table ${keyspace}.${table} not found.`), 404);
      // Only SAI depends on the cluster's version.
      const capabilities = body.kind === 'sai' ? await getClusterCapabilities(ctx.client) : null;
      const cql = build(() =>
        buildCreateIndexCql(schema, body, {
          saiSupported: capabilities?.sai ?? false,
          version: capabilities?.dseVersion ? `DSE ${capabilities.dseVersion}` : (capabilities?.releaseVersion ?? null),
        }),
      );
      res.json({ ok: true, data: await runSchemaChange(ctx.client, [cql]) });
    } catch (err) {
      next(err);
    }
  },
);

schemaRouter.delete(
  '/keyspaces/:keyspace/tables/:table/indexes/:name',
  async (req: Request, res: Response<ApiOk<SchemaChangeResult>>, next: NextFunction) => {
    try {
      const keyspace = requireStringParam(req, 'keyspace');
      const table = requireStringParam(req, 'table');
      const name = requireStringParam(req, 'name');
      const ctx = requireSchemaChange('Dropping indexes', keyspace);
      // Index names are per keyspace: only drop one that is this table's, never another table's of the same name.
      const indexes = await getTableIndexes(ctx.client, keyspace, table);
      if (!indexes.some((i) => i.name === name)) {
        if (!ifExists(req)) throw withStatus(new Error(`Table ${keyspace}.${table} has no index ${name}.`), 404);
        const nothing: SchemaChangeResult = { success: true, statements: [], schemaAgreement: true };
        res.json({ ok: true, data: nothing });
        return;
      }
      const cql = build(() => buildDropIndexCql(keyspace, name, { ifExists: ifExists(req) }));
      res.json({ ok: true, data: await runSchemaChange(ctx.client, [cql]) });
    } catch (err) {
      next(err);
    }
  },
);
