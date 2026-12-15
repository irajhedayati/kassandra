/**
 * Per-statement execution report for the raw CQL editor: one line per
 * statement, colored by state (green done, red failed, blue running, grey
 * queued). Statements after a failure are not run and show as skipped.
 * A statement that ran at a level other than the profile's (or at a serial
 * consistency other than the default SERIAL) shows it. A traced statement
 * has a Trace link that shows its trace under the results.
 */
import type { ConsistencyLevel, CqlStatement, SerialConsistencyLevel } from '@kassandra/shared';

export type StatementStatus = 'queued' | 'running' | 'success' | 'failed' | 'skipped';

export interface StatementRun {
  statement: CqlStatement;
  status: StatementStatus;
  /** Success summary or the error message. */
  detail?: string;
  /** The levels it ran at, as the server reported them. */
  consistency?: ConsistencyLevel;
  serialConsistency?: SerialConsistencyLevel;
  /** Set when it ran with tracing on: the ID of its trace. */
  traceId?: string;
}

const STYLES: Record<StatementStatus, string> = {
  success: 'border-green-200 dark:border-green-900 bg-green-50 text-green-800 dark:text-green-200',
  failed: 'border-red-300 dark:border-red-800 bg-red-50 text-red-800 dark:text-red-200',
  running: 'border-blue-200 dark:border-blue-800 bg-blue-50 text-blue-800',
  queued: 'border-slate-200 bg-slate-100 text-slate-500',
  skipped: 'border-slate-200 bg-slate-100 text-slate-400',
};

const FALLBACK_DETAIL: Partial<Record<StatementStatus, string>> = {
  running: 'Running…',
  queued: 'Queued',
  skipped: 'Skipped (an earlier statement failed)',
};

function Spinner() {
  return (
    <span
      className="inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"
      aria-hidden="true"
    />
  );
}

export function CqlExecutionReport({
  runs,
  profileConsistency,
  shownTrace = null,
  onShowTrace,
}: {
  runs: StatementRun[];
  /** The profile's level; statements that ran at another show theirs. */
  profileConsistency?: ConsistencyLevel;
  /** Position in `runs` of the statement whose trace is shown, if any. */
  shownTrace?: number | null;
  onShowTrace?: (pos: number) => void;
}) {
  if (runs.length === 0) return null;
  return (
    <ul className="space-y-1" data-testid="cql-report">
      {runs.map(({ statement, status, detail, consistency, serialConsistency, traceId }, pos) => (
        <li
          key={statement.index}
          data-status={status}
          title={statement.text}
          className={`flex items-start gap-2 rounded border px-3 py-1.5 text-sm ${STYLES[status]}`}
        >
          <span className="flex h-5 w-4 items-center">
            {(status === 'running' || status === 'queued') && <Spinner />}
          </span>
          <span className="font-mono text-xs leading-5">
            #{statement.index} {statement.command}
          </span>
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
            {detail ?? FALLBACK_DETAIL[status] ?? ''}
          </span>
          {consistency && consistency !== profileConsistency && (
            <LevelBadge
              text={consistency}
              title={`Ran at ${consistency}${profileConsistency ? `; the profile's level is ${profileConsistency}` : ''}`}
            />
          )}
          {serialConsistency && serialConsistency !== 'SERIAL' && (
            <LevelBadge text={`serial ${serialConsistency}`} title={`Serial consistency ${serialConsistency}`} />
          )}
          {traceId && onShowTrace && (
            <button
              type="button"
              onClick={() => onShowTrace(pos)}
              aria-pressed={shownTrace === pos}
              aria-label={`Trace of #${statement.index} ${statement.command}`}
              title={`Show the trace of #${statement.index} under the results`}
              className={`shrink-0 rounded px-1.5 text-xs leading-5 underline-offset-2 hover:underline ${
                shownTrace === pos ? 'bg-current/10 font-semibold' : ''
              }`}
            >
              Trace
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function LevelBadge({ text, title }: { text: string; title: string }) {
  return (
    <span
      title={title}
      className="shrink-0 rounded border border-current/30 px-1.5 font-mono text-xs leading-5 opacity-80"
    >
      {text}
    </span>
  );
}
