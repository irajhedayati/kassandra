/**
 * Query history of the connected profile: one entry per run of the CQL editor.
 * Every route works on the profile of the caller's session and answers 409
 * when it is not connected.
 *
 * Routes (mounted at /api/history):
 *
 *   GET    /?search=&cursor=&limit=  → ApiOk<QueryHistoryPage>, newest first
 *   POST   /                         → body: QueryHistoryRecordRequest → ApiOk<QueryHistoryEntry>
 *   DELETE /:id                      → ApiOk<null>
 *   DELETE /                         → ApiOk<null> (clears the profile's history)
 *
 * The client posts once per run, after its last statement (paging a result does
 * not post). Recording the same text and parameters again replaces the earlier
 * entry, and KASSANDRA_HISTORY_VALUES=false keeps parameter types without their
 * values (see recordHistoryEntry in config/store.ts).
 */
import { Router } from 'express';
import { z } from 'zod';
import type { ApiOk, QueryHistoryEntry, QueryHistoryPage } from '@kassandra/shared';
import { requireSession } from '../cassandra/state.js';
import { clearHistory, deleteHistoryEntry, HistoryError, listHistory, recordHistoryEntry } from '../config/store.js';

export const historyRouter = Router();

const recordSchema = z.object({
  // Kept exactly as typed: re-running the same text is what replaces an entry.
  query: z.string().refine((q) => q.trim() !== '', 'Query is required'),
  params: z
    .array(z.object({ name: z.string().min(1), type: z.string().min(1), value: z.string() }))
    .default([]),
  started_at: z.string().min(1),
  duration_ms: z.number().nonnegative(),
  statements: z.number().int().positive(),
  outcome: z.enum(['success', 'failed', 'partial']),
  error: z.string().nullable().default(null),
});

const listSchema = z.object({
  search: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().positive().optional(),
});

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const first = result.error.issues[0];
    const detail = first ? `${first.path.join('.') || 'body'}: ${first.message}` : 'invalid';
    throw new HistoryError(`Invalid ${what}: ${detail}`, 400);
  }
  return result.data;
}

historyRouter.get('/', async (req, res) => {
  const { profile } = requireSession();
  const { search, cursor, limit } = parse(listSchema, req.query, 'query string');
  const page = await listHistory(profile.name, { search: search || undefined, cursor: cursor || null, limit });
  const body: ApiOk<QueryHistoryPage> = { ok: true, data: page };
  res.json(body);
});

historyRouter.post('/', async (req, res) => {
  const { profile } = requireSession();
  const run = parse(recordSchema, req.body, 'history entry');
  const entry = await recordHistoryEntry({ ...run, profile: profile.name });
  const body: ApiOk<QueryHistoryEntry> = { ok: true, data: entry };
  res.json(body);
});

historyRouter.delete('/:id', async (req, res) => {
  const { profile } = requireSession();
  await deleteHistoryEntry(profile.name, req.params.id as string);
  const body: ApiOk<null> = { ok: true, data: null };
  res.json(body);
});

historyRouter.delete('/', async (_req, res) => {
  const { profile } = requireSession();
  await clearHistory(profile.name);
  const body: ApiOk<null> = { ok: true, data: null };
  res.json(body);
});
