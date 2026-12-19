/**
 * Whether the data browser's ALLOW FILTERING note was dismissed for a table:
 * remembered per keyspace.table in localStorage, so it stays away for that
 * table (and shows for others) across reloads.
 */
import { useState } from 'react';

const STORAGE_KEY = 'kassandra.filterHint.dismissed';

function read(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function useFilterHintDismissed(keyspace: string, table: string): [boolean, () => void] {
  const key = `${keyspace}.${table}`;
  const [dismissed, setDismissed] = useState<string[]>(read);
  const dismiss = () => {
    const next = [...new Set([...read(), key])];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // storage unavailable: dismissed until the page reloads
    }
    setDismissed(next);
  };
  return [dismissed.includes(key), dismiss];
}
