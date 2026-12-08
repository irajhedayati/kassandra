/**
 * Run history of the connected profile, opened from the CQL editor: search,
 * scroll for more, open an entry in the editor (text, parameter types and
 * values), save it as a saved query, delete it, or clear the whole history.
 *
 * Keyboard: Up/Down choose an entry, Enter opens it, Esc closes.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { QueryHistoryEntry, QueryHistoryOutcome } from '@kassandra/shared';
import { clearHistory, deleteHistoryEntry, listHistory } from '../../api/history.js';
import { useCqlDraft } from '../../state/cqlDraft.js';
import { formatDuration, formatRelativeTime } from '../../utils/time.js';
import { useEnterToConfirm } from '../../utils/useEnterToConfirm.js';
import { SaveQueryDialog } from './SaveQueryDialog.js';

interface Props {
  onClose: () => void;
}

const btn =
  'rounded border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50';

const PREVIEW_LINES = 3;
const SEARCH_DELAY_MS = 250;

const OUTCOMES: Record<QueryHistoryOutcome, { label: string; className: string }> = {
  success: {
    label: 'Succeeded',
    className: 'border-green-200 dark:border-green-900 bg-green-50 text-green-800 dark:text-green-200',
  },
  partial: {
    label: 'Partly failed',
    className: 'border-red-300 dark:border-red-800 bg-red-50 text-red-800 dark:text-red-200',
  },
  failed: {
    label: 'Failed',
    className: 'border-red-300 dark:border-red-800 bg-red-50 text-red-800 dark:text-red-200',
  },
};

function preview(query: string): string {
  const lines = query.trim().split('\n');
  return lines.length > PREVIEW_LINES ? `${lines.slice(0, PREVIEW_LINES).join('\n')}\n…` : lines.join('\n');
}

const paramTypes = (e: QueryHistoryEntry) => Object.fromEntries(e.params.map((p) => [p.name, p.type]));
const paramValues = (e: QueryHistoryEntry) => Object.fromEntries(e.params.map((p) => [p.name, p.value]));

export function HistoryDialog({ onClose }: Props) {
  const queryClient = useQueryClient();
  const pushQuery = useCqlDraft((s) => s.pushQuery);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(0);
  const [saving, setSaving] = useState<QueryHistoryEntry | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const history = useInfiniteQuery({
    queryKey: ['history', search],
    queryFn: ({ pageParam }) => listHistory({ search: search || undefined, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    // The dialog is mounted per opening and the history depends on the connected profile: always fetch afresh.
    gcTime: 0,
  });
  const entries = history.data?.pages.flatMap((p) => p.entries) ?? [];
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = history;

  useEffect(() => setSelected(0), [search]);
  useEffect(() => {
    if (selected >= entries.length && entries.length > 0) setSelected(entries.length - 1);
  }, [entries.length, selected]);

  // Infinite scroll: load the next page once the end of the list comes into view.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasNextPage || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([e]) => {
        if (e?.isIntersecting && !isFetchingNextPage) void fetchNextPage();
      },
      { root: listRef.current?.parentElement ?? null },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${selected}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  const onError = (err: unknown) => setMessage(err instanceof Error ? err.message : String(err));

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteHistoryEntry(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['history'] }),
    onError,
  });

  const clearMutation = useMutation({
    mutationFn: clearHistory,
    onSuccess: async () => {
      setConfirmClear(false);
      await queryClient.invalidateQueries({ queryKey: ['history'] });
    },
    onError: (err: unknown) => {
      setConfirmClear(false);
      onError(err);
    },
  });

  const open = (entry: QueryHistoryEntry) => {
    pushQuery(entry.query, paramTypes(entry), paramValues(entry));
    onClose();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (saving || confirmClear) return; // the nested dialog has the keyboard
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (entries.length === 0) return;
      e.preventDefault();
      setSelected((i) => (e.key === 'ArrowDown' ? Math.min(i + 1, entries.length - 1) : Math.max(i - 1, 0)));
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      if ((e.target as HTMLElement).closest('button, a, select, textarea')) return; // Enter clicks the control
      const entry = entries[selected];
      if (!entry) return;
      e.preventDefault();
      open(entry);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d243a]/40 dark:bg-black/60 p-4"
      onKeyDown={onKeyDown}
    >
      <div
        role="dialog"
        aria-label="Query history"
        className="flex max-h-full w-full max-w-2xl flex-col rounded bg-white p-6 shadow-lg"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-slate-900">History</h2>
          <button
            type="button"
            className={`${btn} text-red-600 dark:text-red-400`}
            onClick={() => setConfirmClear(true)}
            disabled={entries.length === 0}
          >
            Clear history
          </button>
        </div>

        <input
          type="search"
          aria-label="Search history"
          placeholder="Search queries"
          autoFocus
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          className="mt-3 w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
        />
        <p className="mt-1 text-xs text-slate-500">
          <kbd className="rounded border border-slate-300 bg-slate-50 px-1">↑</kbd>/
          <kbd className="rounded border border-slate-300 bg-slate-50 px-1">↓</kbd> to choose,{' '}
          <kbd className="rounded border border-slate-300 bg-slate-50 px-1">Enter</kbd> to open in the editor.
        </p>

        {message && (
          <div className="mt-3 rounded border border-red-200 dark:border-red-900 bg-red-50 px-3 py-2 text-sm text-red-700 dark:text-red-300">
            {message}
          </div>
        )}

        <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
          {history.isLoading ? (
            <p className="text-sm text-slate-500">Loading…</p>
          ) : history.isError ? (
            <p className="text-sm text-red-700 dark:text-red-300">
              {history.error instanceof Error ? history.error.message : 'Could not load the history.'}
            </p>
          ) : entries.length === 0 ? (
            <p className="text-sm text-slate-500">
              {search ? 'No queries match your search.' : 'No queries yet. Queries you run in the CQL editor appear here.'}
            </p>
          ) : (
            <ul ref={listRef} role="listbox" aria-label="Query history" className="space-y-2">
              {entries.map((entry, index) => {
                const outcome = OUTCOMES[entry.outcome];
                const isSelected = index === selected;
                return (
                  <li
                    key={entry.id}
                    role="option"
                    aria-selected={isSelected}
                    data-index={index}
                    onClick={() => setSelected(index)}
                    onDoubleClick={() => open(entry)}
                    className={`rounded border p-3 ${
                      isSelected ? 'border-blue-500 bg-blue-50 ring-1 ring-blue-500' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-xs text-slate-800">
                          {preview(entry.query)}
                        </pre>
                        {entry.params.length > 0 && (
                          <p className="mt-1 truncate font-mono text-xs text-slate-500">
                            {entry.params
                              .map((p) => `:${p.name} (${p.type})${p.value !== '' ? ` = ${p.value}` : ''}`)
                              .join(', ')}
                          </p>
                        )}
                        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                          <span className={`rounded border px-1.5 py-0.5 font-medium ${outcome.className}`}>
                            {outcome.label}
                          </span>
                          <time dateTime={entry.started_at} title={new Date(entry.started_at).toLocaleString()}>
                            {formatRelativeTime(entry.started_at)}
                          </time>
                          <span>· {formatDuration(entry.duration_ms)}</span>
                          <span>
                            · {entry.statements} {entry.statements === 1 ? 'statement' : 'statements'}
                          </span>
                        </div>
                        {entry.error && (
                          <p className="mt-1 truncate text-xs text-red-700 dark:text-red-300" title={entry.error}>
                            {entry.error}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-col gap-1.5 sm:flex-row">
                        <button
                          type="button"
                          className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700"
                          onClick={() => open(entry)}
                        >
                          Open
                        </button>
                        <button type="button" className={btn} onClick={() => setSaving(entry)}>
                          Save as query
                        </button>
                        <button
                          type="button"
                          className={`${btn} text-red-600 dark:text-red-400`}
                          aria-label="Delete from history"
                          onClick={() => deleteMutation.mutate(entry.id)}
                          disabled={deleteMutation.isPending}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {hasNextPage && (
            <div ref={sentinelRef} className="mt-3 flex justify-center">
              <button type="button" className={btn} onClick={() => void fetchNextPage()} disabled={isFetchingNextPage}>
                {isFetchingNextPage ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end">
          <button type="button" className={btn} onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      {saving && (
        <SaveQueryDialog
          open
          onClose={() => setSaving(null)}
          initialQuery={saving.query}
          initialParamTypes={paramTypes(saving)}
        />
      )}
      {confirmClear && (
        <ConfirmClear
          pending={clearMutation.isPending}
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => clearMutation.mutate()}
        />
      )}
    </div>
  );
}

function ConfirmClear({ pending, onCancel, onConfirm }: { pending: boolean; onCancel: () => void; onConfirm: () => void }) {
  useEnterToConfirm(true, () => {
    if (!pending) onConfirm();
  });
  return (
    <div className="fixed inset-0 z-[55] flex items-center justify-center bg-[#0d243a]/40 dark:bg-black/60 p-4">
      <div role="dialog" aria-label="Clear history" className="w-full max-w-md rounded bg-white p-6 shadow-lg">
        <h2 className="text-lg font-semibold text-slate-900">Clear the history?</h2>
        <p className="mt-2 text-sm text-slate-600">
          Every query in this connection profile's history is deleted. Saved queries are kept. This cannot be undone.
        </p>
        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={pending}
            className="rounded border border-red-600 bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-700 disabled:opacity-50"
          >
            {pending ? 'Clearing…' : 'Clear history'}
          </button>
        </div>
      </div>
    </div>
  );
}
