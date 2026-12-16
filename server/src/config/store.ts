/**
 * The application's view of persisted settings (connection profiles,
 * favorites, saved queries), per-table column metadata and query history: every operation is
 * forwarded to the active ConfigRepository, one at a time (see serial.ts) so
 * read-modify-write backends cannot lose concurrent updates.
 *
 * Mirrors legacy/src/config/settings.py (ConfigManager).
 */
import type {
  ColumnMetadata,
  ConnectionProfile,
  QueryHistoryEntry,
  QueryHistoryInput,
  QueryHistoryListOptions,
  QueryHistoryPage,
  SavedQuery,
  SavedQueryInput,
  TableMetadataFile,
} from '@kassandra/shared';
import { HistoryError, historyKeepsValues, isSameRun, MAX_HISTORY_PAGE_SIZE } from './history.js';
import { getRepository } from './registry.js';
import { SavedQueryError, type TableColumns, type TableRef } from './repository.js';
import { serialize } from './serial.js';
import { tableFileName } from './tables.js';

export { HistoryError, SavedQueryError };

export function listProfiles(): Promise<ConnectionProfile[]> {
  return serialize(() => getRepository().listProfiles());
}

export function getProfile(name: string): Promise<ConnectionProfile | null> {
  return serialize(() => getRepository().getProfile(name));
}

export function upsertProfile(profile: ConnectionProfile): Promise<ConnectionProfile> {
  return serialize(() => getRepository().upsertProfile(profile));
}

export function deleteProfile(name: string): Promise<void> {
  return serialize(() => getRepository().deleteProfile(name));
}

export function getLastConnection(): Promise<string> {
  return serialize(() => getRepository().getLastConnection());
}

export function setLastConnection(name: string): Promise<void> {
  return serialize(() => getRepository().setLastConnection(name));
}

export function getTableMetadata(connection: string, keyspace: string, table: string): Promise<TableColumns> {
  return serialize(() => getRepository().getTableMetadata({ connection, keyspace, table }));
}

export async function getColumnMetadata(
  connection: string,
  keyspace: string,
  table: string,
  column: string,
): Promise<ColumnMetadata> {
  return (await getTableMetadata(connection, keyspace, table))[column] ?? {};
}

export function setColumnMetadata(
  connection: string,
  keyspace: string,
  table: string,
  column: string,
  metadata: ColumnMetadata,
): Promise<ColumnMetadata> {
  return serialize(() => getRepository().setColumnMetadata({ connection, keyspace, table }, column, metadata));
}

/** Remove the table's column metadata (the table was dropped). */
export function deleteTableMetadata(connection: string, keyspace: string, table: string): Promise<void> {
  return serialize(() => getRepository().deleteTableMetadata({ connection, keyspace, table }));
}

/** Remove one column's metadata (the column was dropped). */
export function deleteColumnMetadata(connection: string, keyspace: string, table: string, column: string): Promise<void> {
  const ref = { connection, keyspace, table };
  return serialize(async () => {
    const repository = getRepository();
    const columns = await repository.getTableMetadata(ref);
    if (!(column in columns)) return;
    const { [column]: _dropped, ...rest } = columns;
    await repository.replaceTableMetadata(ref, rest);
  });
}

/** Move a column's metadata to its new name (the column was renamed). */
export function renameColumnMetadata(
  connection: string,
  keyspace: string,
  table: string,
  from: string,
  to: string,
): Promise<void> {
  return serialize(() => getRepository().renameColumnMetadata({ connection, keyspace, table }, from, to));
}

/** Remove the keyspace from the profile's favorites and the metadata of its tables (the keyspace was dropped). */
export function forgetKeyspace(connection: string, keyspace: string): Promise<void> {
  return serialize(async () => {
    const repository = getRepository();
    for (const t of await repository.listTables()) {
      if (t.connection === connection && t.keyspace === keyspace) await repository.deleteTableMetadata(t);
    }
    if ((await repository.getFavoriteKeyspaces(connection)).includes(keyspace)) {
      await repository.removeFavoriteKeyspace(connection, keyspace);
    }
  });
}

/** Every table that has metadata, as the entries of the "import from" list, sorted by name. */
export function listTableFiles(): Promise<TableMetadataFile[]> {
  return serialize(async () =>
    (await getRepository().listTables())
      .map((t) => ({ file: tableFileName(t.connection, t.keyspace, t.table), ...t }))
      .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)),
  );
}

/** Run `fn` against the active repository as one uninterrupted step. */
export function withRepository<T>(fn: (repository: ReturnType<typeof getRepository>) => Promise<T>): Promise<T> {
  return serialize(() => fn(getRepository()));
}

export function getFavoriteKeyspaces(profileName: string): Promise<string[]> {
  return serialize(() => getRepository().getFavoriteKeyspaces(profileName));
}

export function addFavoriteKeyspace(profileName: string, keyspace: string): Promise<string[]> {
  return serialize(() => getRepository().addFavoriteKeyspace(profileName, keyspace));
}

export function removeFavoriteKeyspace(profileName: string, keyspace: string): Promise<string[]> {
  return serialize(() => getRepository().removeFavoriteKeyspace(profileName, keyspace));
}

export function listSavedQueries(): Promise<SavedQuery[]> {
  return serialize(() => getRepository().listSavedQueries());
}

export function createSavedQuery(input: SavedQueryInput): Promise<SavedQuery> {
  return serialize(() => getRepository().createSavedQuery(input));
}

export function updateSavedQuery(id: string, input: SavedQueryInput): Promise<SavedQuery> {
  return serialize(() => getRepository().updateSavedQuery(id, input));
}

export function deleteSavedQuery(id: string): Promise<void> {
  return serialize(() => getRepository().deleteSavedQuery(id));
}

/** Upsert by name: existing queries with the same name are overwritten. */
export function importSavedQueries(inputs: SavedQueryInput[]): Promise<{ created: number; updated: number }> {
  return serialize(() => getRepository().importSavedQueries(inputs));
}

export function addHistoryEntry(input: QueryHistoryInput): Promise<QueryHistoryEntry> {
  return serialize(() => getRepository().addHistoryEntry(input));
}

/**
 * Record one run of the CQL editor. An earlier run of the same text with the
 * same parameters is replaced, so re-running a query moves it to the top
 * instead of duplicating it. Without KASSANDRA_HISTORY_VALUES, parameter values
 * are blanked first (and runs that differ only in values count as the same).
 */
export function recordHistoryEntry(input: QueryHistoryInput): Promise<QueryHistoryEntry> {
  const entry = historyKeepsValues() ? input : { ...input, params: input.params.map((p) => ({ ...p, value: '' })) };
  return serialize(async () => {
    // Checked here too so that a bad entry cannot remove the one it would replace.
    if (Number.isNaN(Date.parse(entry.started_at))) throw new HistoryError(`Invalid started_at: ${entry.started_at}`, 400);
    const repository = getRepository();
    const duplicates: string[] = [];
    let cursor: string | null = null;
    do {
      const page: QueryHistoryPage = await repository.listHistory(entry.profile, {
        search: entry.query,
        cursor,
        limit: MAX_HISTORY_PAGE_SIZE,
      });
      duplicates.push(...page.entries.filter((e) => isSameRun(e, entry)).map((e) => e.id));
      cursor = page.next_cursor;
    } while (cursor);
    for (const id of duplicates) await repository.deleteHistoryEntry(entry.profile, id);
    return repository.addHistoryEntry(entry);
  });
}

export function listHistory(profileName: string, options?: QueryHistoryListOptions): Promise<QueryHistoryPage> {
  return serialize(() => getRepository().listHistory(profileName, options));
}

export function deleteHistoryEntry(profileName: string, id: string): Promise<void> {
  return serialize(() => getRepository().deleteHistoryEntry(profileName, id));
}

export function clearHistory(profileName: string): Promise<void> {
  return serialize(() => getRepository().clearHistory(profileName));
}

export type { TableRef };
