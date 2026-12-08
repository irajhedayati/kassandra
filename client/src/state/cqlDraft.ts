import { create } from 'zustand';

interface CqlDraftState {
  /** Set by Insert/Update forms, saved queries and the history; consumed once by CqlEditor then cleared. */
  pending: {
    text: string;
    paramTypes?: Record<string, string>;
    /** Parameter values to fill in (the history); otherwise the values start empty. */
    paramValues?: Record<string, string>;
    nonce: number;
  } | null;
  pushQuery: (text: string, paramTypes?: Record<string, string>, paramValues?: Record<string, string>) => void;
  clearPending: () => void;
}

let nextNonce = 1;

export const useCqlDraft = create<CqlDraftState>((set) => ({
  pending: null,
  pushQuery: (text, paramTypes, paramValues) => set({ pending: { text, paramTypes, paramValues, nonce: nextNonce++ } }),
  clearPending: () => set({ pending: null }),
}));
