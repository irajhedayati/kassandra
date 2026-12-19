/**
 * The data browser's note when the applied filters need ALLOW FILTERING: the
 * columns that are neither key columns nor indexed for their filter, what that
 * costs, and a Create index shortcut for each (when the profile may create
 * indexes). Dismissed per table (state/filterHint.ts).
 */
import type { UnindexedFilter } from '../../utils/allowFiltering.js';

interface Props {
  unindexed: UnindexedFilter[];
  /** Opens the Create index dialog for a column; no shortcuts without it. */
  onCreateIndex?: (filter: UnindexedFilter) => void;
  onDismiss: () => void;
}

const TARGET_TEXT: Record<UnindexedFilter['target'], string> = {
  column: '',
  values: ' values',
  keys: ' keys',
  entries: ' entries',
  full: '',
};

export function AllowFilteringNote({ unindexed, onCreateIndex, onDismiss }: Props) {
  if (unindexed.length === 0) return null;
  const names = unindexed.map((u) => u.column);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return (
    <div
      role="note"
      aria-label="ALLOW FILTERING"
      className="flex items-start justify-between gap-3 rounded border border-amber-200 dark:border-amber-900 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:text-amber-200"
    >
      <div className="space-y-1.5">
        <p>
          The filter on <span className="font-mono">{list}</span> uses <code>ALLOW FILTERING</code>:{' '}
          {names.length === 1 ? 'it is' : 'they are'} neither part of the primary key nor indexed, so Cassandra reads
          the table and drops the rows that don't match. On a large table that can scan every partition and be slow.
        </p>
        {onCreateIndex && (
          <div className="flex flex-wrap gap-2">
            {unindexed.map((u) => (
              <button
                key={u.column}
                type="button"
                onClick={() => onCreateIndex(u)}
                className="rounded border border-amber-300 dark:border-amber-800 bg-white px-2 py-0.5 text-xs text-amber-800 dark:text-amber-200 hover:bg-amber-100"
              >
                Create index on {u.column}
                {TARGET_TEXT[u.target]}
              </button>
            ))}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss for this table"
        title="Don't show this again for this table"
        className="rounded px-1.5 text-lg leading-none text-amber-700 dark:text-amber-300 hover:bg-amber-100"
      >
        ×
      </button>
    </div>
  );
}
