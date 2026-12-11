/**
 * Schema introspection over Cassandra system_schema tables.
 *
 * Routes (mounted at /api/schema):
 *
 *   GET /keyspaces                          → ApiOk<KeyspaceList>
 *   POST /keyspaces                         → CREATE KEYSPACE; ApiOk<{ keyspace }>
 *   GET /keyspaces/:ks/tables               → ApiOk<TableList>
 *   POST /keyspaces/:ks/tables              → CREATE TABLE; ApiOk<{ table }>
 *   GET /keyspaces/:ks/tables/:t            → ApiOk<TableSchema>
 *   GET /keyspaces/:ks/cql                  → ApiOk<SchemaCql>, the CREATE KEYSPACE statement
 *   GET /keyspaces/:ks/tables/:t/cql        → ApiOk<SchemaCql>, CREATE TABLE plus its CREATE INDEX statements
 *
 * The cql routes answer 404 when the keyspace or table doesn't exist.
 *
 * The POST routes are refused (403) while the connected profile is read-only.
 *
 * Owns: src/cassandra/schema.ts, src/cassandra/describe.ts.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { CqlBuildError, buildCreateTableCql } from '@kassandra/shared';
import type {
  ApiOk,
  CreateKeyspaceRequest,
  CreateTableRequest,
  KeyspaceList,
  SchemaCql,
  TableList,
  TableSchema,
} from '@kassandra/shared';
import { buildCreateKeyspaceCql } from '../cassandra/keyspace.js';
import { describeKeyspace, describeTable } from '../cassandra/describe.js';
import { requireSession, requireWritableSession } from '../cassandra/state.js';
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
      const tables = await getTables(ctx.client, keyspace);
      res.json({ ok: true, data: { tables } });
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
      const schema = await getTableSchema(ctx.client, keyspace, table);
      res.json({ ok: true, data: schema });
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
