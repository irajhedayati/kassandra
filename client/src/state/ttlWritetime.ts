/**
 * The data browser's TTL / write time toggle: off by default and remembered
 * per table in localStorage (a browser preference, like the appearance).
 */
import { useCallback, useState } from 'react';

const PREFIX = 'kassandra.ttlWritetime.';

export function ttlWritetimeStorageKey(keyspace: string, table: string): string {
  return `${PREFIX}${keyspace}.${table}`;
}

function read(key: string): boolean {
  try {
    return localStorage.getItem(key) === 'on';
  } catch {
    return false;
  }
}

function write(key: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(key, 'on');
    else localStorage.removeItem(key);
  } catch {
    // storage unavailable: the choice still applies until the table changes
  }
}

/** `[on, setOn]` for the table; switching tables reads that table's choice at once. */
export function useTtlWritetime(keyspace: string, table: string): [boolean, (on: boolean) => void] {
  const key = ttlWritetimeStorageKey(keyspace, table);
  const [state, setState] = useState(() => ({ key, on: read(key) }));
  let current = state;
  if (state.key !== key) {
    current = { key, on: read(key) };
    setState(current);
  }
  const setOn = useCallback(
    (on: boolean) => {
      write(key, on);
      setState({ key, on });
    },
    [key],
  );
  return [current.on, setOn];
}
