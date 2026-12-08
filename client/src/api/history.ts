import type {
  QueryHistoryEntry,
  QueryHistoryListOptions,
  QueryHistoryPage,
  QueryHistoryRecordRequest,
} from '@kassandra/shared';
import { apiGet, apiSend } from './client.js';

/** Typed wrappers for the /api/history routes (the history of the connected profile). */

export function listHistory(options: QueryHistoryListOptions = {}): Promise<QueryHistoryPage> {
  const params = new URLSearchParams();
  if (options.search) params.set('search', options.search);
  if (options.cursor) params.set('cursor', options.cursor);
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  const query = params.toString();
  return apiGet<QueryHistoryPage>(query ? `/api/history?${query}` : '/api/history');
}

export function recordHistory(run: QueryHistoryRecordRequest): Promise<QueryHistoryEntry> {
  return apiSend<QueryHistoryEntry>('POST', '/api/history', run);
}

export function deleteHistoryEntry(id: string): Promise<null> {
  return apiSend<null>('DELETE', `/api/history/${encodeURIComponent(id)}`);
}

export function clearHistory(): Promise<null> {
  return apiSend<null>('DELETE', '/api/history');
}
