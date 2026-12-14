/**
 * The CQL editor's consistency override: chosen per browser tab (kept in
 * sessionStorage, so it survives a reload of the tab but not other tabs), and
 * dropped when the tab connects to a different profile. null means the
 * profile's level (or, for serial consistency, Cassandra's default SERIAL).
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import {
  isConsistencyLevel,
  SERIAL_CONSISTENCY_LEVELS,
  type ConsistencyLevel,
  type SerialConsistencyLevel,
} from '@kassandra/shared';

const STORAGE_KEY = 'kassandra.cqlConsistency';

interface Stored {
  /** The profile the choice was made for. */
  profile: string | null;
  consistency: ConsistencyLevel | null;
  serialConsistency: SerialConsistencyLevel | null;
}

const EMPTY: Stored = { profile: null, consistency: null, serialConsistency: null };

const isSerial = (v: unknown): v is SerialConsistencyLevel =>
  typeof v === 'string' && (SERIAL_CONSISTENCY_LEVELS as readonly string[]).includes(v);

function readStored(): Stored {
  try {
    const raw = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<Stored> | null;
    if (!raw || typeof raw !== 'object') return EMPTY;
    return {
      profile: typeof raw.profile === 'string' ? raw.profile : null,
      consistency: isConsistencyLevel(raw.consistency) ? raw.consistency : null,
      serialConsistency: isSerial(raw.serialConsistency) ? raw.serialConsistency : null,
    };
  } catch {
    return EMPTY;
  }
}

function write(state: Stored): void {
  try {
    if (state.consistency === null && state.serialConsistency === null) sessionStorage.removeItem(STORAGE_KEY);
    else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // storage unavailable: the choice still applies until the page reloads
  }
}

interface CqlConsistencyState extends Stored {
  set: (patch: Partial<Omit<Stored, 'profile'>> & { profile: string | null }) => void;
  reset: () => void;
}

export const useCqlConsistencyStore = create<CqlConsistencyState>((set, get) => ({
  ...readStored(),
  set: (patch) => {
    // A choice for another profile doesn't carry over.
    const base: Stored = get().profile === patch.profile ? get() : EMPTY;
    const next: Stored = {
      consistency: base.consistency,
      serialConsistency: base.serialConsistency,
      ...patch,
    };
    write(next);
    set(next);
  },
  reset: () => {
    write(EMPTY);
    set(EMPTY);
  },
}));

/**
 * The override for the connected profile `profileName`; switching to another
 * profile resets it. Disconnecting keeps it, so reconnecting to the same
 * profile finds it again.
 */
export function useCqlConsistency(profileName: string | null | undefined) {
  const store = useCqlConsistencyStore();
  const current = profileName ?? null;
  const mine = current !== null && store.profile === current;

  useEffect(() => {
    if (current !== null && store.profile !== null && store.profile !== current) store.reset();
  }, [current, store.profile, store.reset]);

  return {
    consistency: mine ? store.consistency : null,
    serialConsistency: mine ? store.serialConsistency : null,
    setConsistency: (consistency: ConsistencyLevel | null) => store.set({ profile: current, consistency }),
    setSerialConsistency: (serialConsistency: SerialConsistencyLevel | null) =>
      store.set({ profile: current, serialConsistency }),
  };
}
