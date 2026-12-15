/**
 * Monaco-based CQL editor + execute button. The content is split on `;` and
 * run statement by statement (at most one SELECT); an execution report shows
 * the state of each, and the SELECT's rows are rendered below as a table.
 *
 * Layout:
 *  - Mounted at the bottom of the main pane (see App.tsx).
 *  - Independent of keyspace/table selection; fires raw CQL against the
 *    active session.
 *  - The toolbar stays pinned to the top while the pane (which App.tsx caps
 *    in height) scrolls through long results or a trace, with a border once
 *    something has scrolled under it.
 *
 * Shortcuts:
 *  - Cmd/Ctrl + Enter executes the current query (mirrors legacy
 *    `legacy/src/view/cql_view.py`).
 *  - Format CQL reformats the query in place and upper-cases keywords (nothing is run or saved).
 *  - History lists earlier runs of this profile; opening one restores its text and parameters.
 *
 * History: each run is recorded once it ends (text, parameters, statement count,
 * outcome, total duration); Next page is not a new run and records nothing.
 *
 * Consistency: the selectors next to Execute Query override the profile's level
 * (and the serial consistency of lightweight transactions) for every statement
 * of a run and its Next page; the choice is kept per tab and reset when the tab
 * connects to another profile (state/cqlConsistency.ts). The report shows the
 * level of each statement that ran at one other than the profile's.
 *
 * Trace: with Enable Tracing on (a switch, or a checked item in the ⋯ menu
 * when the toolbar is narrow), every statement of the run (and its Next
 * page) runs with tracing on; each one that ran gets a Trace link in the
 * report, and the trace view (CqlTrace) opens under the results on the last
 * one. The toggle is not remembered: tracing writes to system_traces on the
 * cluster, so it starts off.
 *
 * Owned by the cql lane.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import {
  CONSISTENCY_LEVELS,
  SERIAL_CONSISTENCY_LEVELS,
  extractParamNames,
  formatCql,
  splitCqlStatements,
  type ConsistencyLevel,
  type SerialConsistencyLevel,
  type QueryHistoryOutcome,
  type QueryHistoryParam,
  type QueryResponse,
} from '@kassandra/shared';
import { execCql } from '../../api/cql.js';
import { recordHistory } from '../../api/history.js';
import { describeSuccess } from '../../utils/cqlReport.js';
import { useCqlDraft } from '../../state/cqlDraft.js';
import { CqlResults } from './CqlResults.js';
import type { ExportTarget } from '../../api/export.js';
import { CqlParams } from './CqlParams.js';
import { CqlExecutionReport, type StatementRun } from './CqlExecutionReport.js';
import { CqlTrace } from './CqlTrace.js';
import { SaveQueryDialog } from '../Dialogs/SaveQueryDialog.js';
import { SavedQueriesDialog } from '../Dialogs/SavedQueriesDialog.js';
import { HistoryDialog } from '../Dialogs/HistoryDialog.js';
import { registerCqlCompletionProvider } from './cqlCompletion.js';
import { useMonacoTheme } from '../../state/appearance.js';
import { formatDuration } from '../../utils/time.js';
import { useCqlConsistency } from '../../state/cqlConsistency.js';
import { ToolbarMenu, type ToolbarMenuItem } from './ToolbarMenu.js';

const DEFAULT_PAGE_SIZE = 100;

interface ExecInfo {
  startedAt: Date;
  durationMs: number;
}

/** The overrides a run was started with; Next page reuses them. */
interface RunLevels {
  consistency: ConsistencyLevel | null;
  serialConsistency: SerialConsistencyLevel | null;
  trace: boolean;
}

interface Props {
  /** The connected profile, whose level applies when no override is chosen. */
  profileName?: string | null;
  profileConsistency?: ConsistencyLevel;
}

export function CqlEditor({ profileName = null, profileConsistency }: Props = {}) {
  const monacoTheme = useMonacoTheme();
  const levels = useCqlConsistency(profileName);
  const [trace, setTrace] = useState(false);
  const levelsRef = useRef<RunLevels>({ consistency: null, serialConsistency: null, trace: false });
  levelsRef.current = { consistency: levels.consistency, serialConsistency: levels.serialConsistency, trace };
  const runLevelsRef = useRef<RunLevels>({ consistency: null, serialConsistency: null, trace: false });
  // Position in `runs` of the statement whose trace is shown under the results.
  const [tracePos, setTracePos] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [query, setQuery] = useState<string>('');
  // Rows of the SELECT statement, if any, and where it sits in `runs` (for paging).
  const [result, setResult] = useState<QueryResponse | null>(null);
  // The SELECT behind `result`, as it ran, for Export.
  const [exportTarget, setExportTarget] = useState<ExportTarget | null>(null);
  const [runs, setRuns] = useState<StatementRun[]>([]);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [selectPos, setSelectPos] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const [execInfo, setExecInfo] = useState<ExecInfo | null>(null);
  const [pagingState, setPagingState] = useState<string | null>(null);
  const [paramTypes, setParamTypes] = useState<Record<string, string>>({});
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [saveOpen, setSaveOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const queryRef = useRef<string>('');
  const paramsRef = useRef<{ types: Record<string, string>; values: Record<string, string> }>({
    types: {},
    values: {},
  });
  paramsRef.current = { types: paramTypes, values: paramValues };
  const completionDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  // Out of view once the pane has scrolled, i.e. while the toolbar is pinned.
  const pinSentinelRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);
  const pending = useCqlDraft((s) => s.pending);
  const clearPending = useCqlDraft((s) => s.clearPending);

  useEffect(() => () => completionDisposableRef.current?.dispose(), []);

  useEffect(() => {
    const sentinel = pinSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setPinned(entry ? !entry.isIntersecting : false));
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  // Consume a query pushed from Insert/Update forms, saved queries or the
  // history: load it into the editor, expand it if collapsed, and scroll it into view.
  useEffect(() => {
    if (!pending) return;
    queryRef.current = pending.text;
    setQuery(pending.text);
    setParamTypes(pending.paramTypes ?? {});
    setParamValues(pending.paramValues ?? {});
    setCollapsed(false);
    clearPending();
    requestAnimationFrame(() => {
      containerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }, [pending, clearPending]);

  const updateRun = (pos: number, patch: Partial<StatementRun>) =>
    setRuns((prev) => prev.map((r, i) => (i === pos ? { ...r, ...patch } : r)));

  /** The editor's parameters as they are now, in the order they appear in `text`. */
  const currentParams = (text: string): QueryHistoryParam[] => {
    const { types, values } = paramsRef.current;
    return extractParamNames(text).map((name) => ({ name, type: types[name] ?? 'text', value: values[name] ?? '' }));
  };

  /** The bound parameters of a statement, from the editor's values now. */
  const paramsFor = (text: string): Record<string, { type: string; value: string }> => {
    const { types, values } = paramsRef.current;
    return Object.fromEntries(
      extractParamNames(text).map((n) => [n, { type: types[n] ?? 'text', value: values[n] ?? '' }]),
    );
  };

  const execStatement = async (text: string, ps: string | null): Promise<QueryResponse> => {
    const params = paramsFor(text);
    const { consistency, serialConsistency, trace: traced } = runLevelsRef.current;
    try {
      return await execCql({
        query: text,
        pageSize: DEFAULT_PAGE_SIZE,
        pagingState: ps,
        params,
        ...(consistency ? { consistency } : {}),
        ...(serialConsistency ? { serialConsistency } : {}),
        ...(traced ? { trace: true } : {}),
      });
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : String(err) };
    }
  };

  /** Run every statement in the editor in order; stops at the first failure. */
  const runAll = useCallback(async () => {
    if (runningRef.current) return;
    setResult(null);
    setExportTarget(null);
    setPagingState(null);
    setSelectPos(null);
    setExecInfo(null);
    setNotice(null);
    setTracePos(null);

    const text = queryRef.current;
    const params = currentParams(text);
    runLevelsRef.current = { ...levelsRef.current };
    const statements = splitCqlStatements(text);
    if (statements.length === 0) {
      setRuns([]);
      setNotice({ kind: 'info', text: 'Empty query' });
      return;
    }
    const selects = statements.filter((s) => s.command === 'SELECT');
    if (selects.length > 1) {
      setRuns([]);
      setNotice({
        kind: 'error',
        text: `Only one SELECT statement is allowed per execution, found ${selects.length} (#${selects
          .map((s) => s.index)
          .join(', #')}). Nothing was run.`,
      });
      return;
    }

    runningRef.current = true;
    setRunning(true);
    const startedAt = new Date();
    const t0 = performance.now();
    setRuns(statements.map((statement) => ({ statement, status: 'queued' })));
    let executed = 0;
    let error: string | null = null;
    let lastTraced: number | null = null;
    try {
      for (let pos = 0; pos < statements.length; pos++) {
        const statement = statements[pos]!;
        updateRun(pos, { status: 'running' });
        const res = await execStatement(statement.text, null);
        executed = pos + 1;
        if (!res.success) {
          error = res.message;
          setRuns((prev) =>
            prev.map((r, i) =>
              i === pos
                ? { ...r, status: 'failed', detail: res.message, ...levelsOf(res) }
                : i > pos
                  ? { ...r, status: 'skipped' }
                  : r,
            ),
          );
          break;
        }
        updateRun(pos, {
          status: 'success',
          detail: describeSuccess(statement.command, res),
          ...levelsOf(res),
          ...traceOf(res),
        });
        if (res.traceId) lastTraced = pos;
        if (statement.command === 'SELECT') {
          const { consistency } = runLevelsRef.current;
          setResult(res);
          setExportTarget({
            kind: 'cql',
            request: {
              query: statement.text,
              params: paramsFor(statement.text),
              ...(consistency ? { consistency } : {}),
            },
          });
          setPagingState(res.pagingState);
          setSelectPos(pos);
        }
      }
    } finally {
      const durationMs = performance.now() - t0;
      setExecInfo({ startedAt, durationMs });
      setTracePos(lastTraced);
      runningRef.current = false;
      setRunning(false);
      // One history entry per run; failing to record it must not disturb the editor.
      if (executed > 0) {
        const outcome: QueryHistoryOutcome = error === null ? 'success' : executed > 1 ? 'partial' : 'failed';
        recordHistory({
          query: text,
          params,
          started_at: startedAt.toISOString(),
          duration_ms: Math.round(durationMs),
          statements: executed,
          outcome,
          error,
        }).catch((err) => console.warn('[kassandra] could not record the query in the history:', err));
      }
    }
  }, []);

  /** Fetch the next page of the SELECT only; the other statements are not re-run. */
  const runNextPage = async () => {
    const run = selectPos === null ? undefined : runs[selectPos];
    if (!run || !pagingState || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    const startedAt = new Date();
    const t0 = performance.now();
    updateRun(selectPos!, { status: 'running' });
    try {
      const res = await execStatement(run.statement.text, pagingState);
      if (res.success) {
        updateRun(selectPos!, {
          status: 'success',
          detail: describeSuccess('SELECT', res),
          ...levelsOf(res),
          ...traceOf(res),
        });
        setResult(res);
        setPagingState(res.pagingState);
      } else {
        // The trace of the previous page doesn't describe this one.
        updateRun(selectPos!, { status: 'failed', detail: res.message, ...levelsOf(res), traceId: undefined });
        if (tracePos === selectPos) setTracePos(null);
        setPagingState(null);
      }
    } finally {
      setExecInfo({ startedAt, durationMs: performance.now() - t0 });
      runningRef.current = false;
      setRunning(false);
    }
  };

  const handleEditorMount: OnMount = useCallback(
    (editor, monaco) => {
      editor.addCommand(
        monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter,
        () => {
          // Always start a fresh run when triggered from the editor.
          void runAll();
        },
      );
      completionDisposableRef.current?.dispose();
      completionDisposableRef.current = registerCqlCompletionProvider(monaco);
    },
    [runAll],
  );

  const onChange = useCallback((value: string | undefined) => {
    const v = value ?? '';
    queryRef.current = v;
    setQuery(v);
  }, []);

  // Layout only: the formatted text goes back into the editor (Undo restores the old one);
  // nothing is run or saved.
  const onFormat = () => {
    try {
      const formatted = formatCql(queryRef.current);
      if (formatted === queryRef.current) return;
      queryRef.current = formatted;
      setQuery(formatted);
      setNotice(null);
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : 'Could not format this query.' });
    }
  };

  const onExecute = () => {
    void runAll();
  };

  const onNextPage = () => {
    void runNextPage();
  };

  const paramNames = extractParamNames(query);
  const traced = tracePos === null ? undefined : runs[tracePos];
  const shownTrace = traced?.traceId ? { traceId: traced.traceId, statement: traced.statement } : null;
  const hasMore = result?.success === true && result.hasMorePages && pagingState !== null;

  const consistencyOptions = [
    { value: '', label: `Profile default${profileConsistency ? ` (${profileConsistency})` : ''}` },
    ...CONSISTENCY_LEVELS.map((level) => ({ value: level, label: level })),
  ];
  const serialOptions = [
    { value: '', label: 'Serial default' },
    ...SERIAL_CONSISTENCY_LEVELS.map((level) => ({ value: level, label: level })),
  ];
  const setConsistency = (value: string) => levels.setConsistency((value || null) as ConsistencyLevel | null);
  const setSerialConsistency = (value: string) =>
    levels.setSerialConsistency((value || null) as SerialConsistencyLevel | null);

  // Collapse the toolbar as far as it takes to fit (see useToolbarFit): first
  // the buttons move into the "⋯" menu, then the selectors too, as submenus.
  // Execute Query and Next page always stay.
  const fit = useToolbarFit(toolbarRef, [!collapsed && hasMore, running, profileConsistency ?? '']);
  const buttonsInline = fit < 1;
  const selectsInline = fit < 2;
  const menuItems: ToolbarMenuItem[] = [
    { kind: 'action', label: 'Format CQL', onSelect: onFormat, disabled: !query.trim(), title: FORMAT_TITLE },
    { kind: 'action', label: 'Save query', onSelect: () => setSaveOpen(true), disabled: !query.trim() },
    { kind: 'action', label: 'Saved queries', onSelect: () => setManageOpen(true) },
    { kind: 'action', label: 'History', onSelect: () => setHistoryOpen(true), title: HISTORY_TITLE },
    { kind: 'toggle', label: 'Enable Tracing', checked: trace, onChange: setTrace, title: TRACE_TITLE },
    {
      kind: 'choice',
      label: 'Consistency level',
      value: levels.consistency ?? '',
      options: consistencyOptions,
      onChange: setConsistency,
    },
    {
      kind: 'choice',
      label: 'Serial consistency',
      value: levels.serialConsistency ?? '',
      options: serialOptions,
      onChange: setSerialConsistency,
    },
  ];
  const menuShown = menuItems.filter((item) => item.kind !== 'choice' || !selectsInline);

  return (
    <div ref={containerRef} className="relative flex flex-col gap-3 px-6 py-3">
      <div ref={pinSentinelRef} aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-px" />
      {/* Pinned over the pane's padding (negative margins keep the layout as it was), above
          Monaco's layers and the results' popovers; the ⋯ menu is in a portal above it. */}
      <div
        ref={toolbarRef}
        data-pinned={pinned || undefined}
        className={`sticky top-0 z-40 -mx-6 -mt-3 -mb-2 flex items-center justify-between gap-3 border-b bg-white px-6 pt-3 pb-2 ${
          pinned ? 'border-slate-200 shadow-sm' : 'border-transparent'
        }`}
      >
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-slate-700"
          aria-expanded={!collapsed}
        >
          <span className={`inline-block transition-transform ${collapsed ? '-rotate-90' : ''}`}>▾</span>
          CQL Editor
        </button>
        <div className="flex shrink-0 items-center gap-2">
          {!collapsed && hasMore && (
            <button type="button" onClick={onNextPage} disabled={running} className={BUTTON_CLASS}>
              Next page
            </button>
          )}
          {buttonsInline && (
            <>
              <button
                type="button"
                onClick={onFormat}
                disabled={!query.trim()}
                title={FORMAT_TITLE}
                className={BUTTON_CLASS}
              >
                Format CQL
              </button>
              <button
                type="button"
                onClick={() => setSaveOpen(true)}
                disabled={!query.trim()}
                className={BUTTON_CLASS}
              >
                Save query
              </button>
              <button type="button" onClick={() => setManageOpen(true)} className={BUTTON_CLASS}>
                Saved queries
              </button>
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                title={HISTORY_TITLE}
                className={BUTTON_CLASS}
              >
                History
              </button>
            </>
          )}
          {selectsInline && (
            <>
              <select
                aria-label="Consistency level"
                title="Consistency level of every statement in the run (and Next page)"
                value={levels.consistency ?? ''}
                onChange={(e) => setConsistency(e.target.value)}
                className={SELECT_CLASS}
              >
                {consistencyOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Serial consistency"
                title="Serial consistency of lightweight transactions (INSERT, UPDATE or DELETE with IF)"
                value={levels.serialConsistency ?? ''}
                onChange={(e) => setSerialConsistency(e.target.value)}
                className={`${SELECT_CLASS} text-xs`}
              >
                {serialOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </>
          )}
          {buttonsInline && <TracingSwitch on={trace} onChange={setTrace} />}
          {!buttonsInline && <ToolbarMenu items={menuShown} />}
          <button
            type="button"
            onClick={onExecute}
            disabled={running}
            className="shrink-0 whitespace-nowrap rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {running ? 'Running…' : 'Execute Query'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          <div className="isolate rounded border border-slate-200">
            <Editor
              height="240px"
              defaultLanguage="sql"
              language="sql"
              theme={monacoTheme}
              value={query}
              onChange={onChange}
              onMount={handleEditorMount}
              options={{
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                fontSize: 13,
                automaticLayout: true,
                tabSize: 2,
                wordWrap: 'on',
              }}
            />
          </div>

          <CqlParams
            names={paramNames}
            types={paramTypes}
            values={paramValues}
            onTypeChange={(n, t) => setParamTypes((p) => ({ ...p, [n]: t }))}
            onValueChange={(n, v) => setParamValues((p) => ({ ...p, [n]: v }))}
            onSubmit={onExecute}
          />

          <p className="text-xs text-slate-500">
            Separate several statements with <code>;</code> to run them one by one (at most one <code>SELECT</code>).
            Use <code>:name</code> for parameters. Press <kbd className="rounded border border-slate-300 bg-slate-50 px-1">Cmd</kbd>/
            <kbd className="rounded border border-slate-300 bg-slate-50 px-1">Ctrl</kbd> +{' '}
            <kbd className="rounded border border-slate-300 bg-slate-50 px-1">Enter</kbd> to execute.
          </p>

          {notice && (
            <div
              className={`rounded border px-3 py-2 text-sm ${
                notice.kind === 'error'
                  ? 'border-red-300 dark:border-red-800 bg-red-50 text-red-800 dark:text-red-200'
                  : 'border-green-200 dark:border-green-900 bg-green-50 text-green-800 dark:text-green-200'
              }`}
            >
              {notice.text}
            </div>
          )}

          <CqlExecutionReport
            runs={runs}
            profileConsistency={profileConsistency}
            shownTrace={tracePos}
            onShowTrace={setTracePos}
          />

          <CqlResults result={result} exportTarget={exportTarget} />

          {execInfo && !running && (
            <p className="text-xs text-slate-500" data-testid="cql-status">
              Executed {execInfo.startedAt.toLocaleString()} · took{' '}
              {formatDuration(execInfo.durationMs)}
            </p>
          )}

          {shownTrace && (
            <CqlTrace
              key={shownTrace.traceId}
              traceId={shownTrace.traceId}
              label={`#${shownTrace.statement.index} ${shownTrace.statement.command}`}
              onClose={() => setTracePos(null)}
            />
          )}
        </>
      )}

      {saveOpen && (
        <SaveQueryDialog
          open
          onClose={() => setSaveOpen(false)}
          initialQuery={query}
          initialParamTypes={paramTypes}
        />
      )}
      <SavedQueriesDialog open={manageOpen} onClose={() => setManageOpen(false)} />
      {historyOpen && <HistoryDialog onClose={() => setHistoryOpen(false)} />}
    </div>
  );
}

const BUTTON_CLASS =
  'shrink-0 whitespace-nowrap rounded border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const SELECT_CLASS =
  'shrink-0 rounded border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700 hover:bg-slate-50';
const FORMAT_TITLE = 'Reformat the query without running or saving it';
const HISTORY_TITLE = 'Queries you ran with this connection profile';
const TRACE_TITLE =
  'Run each statement with tracing on: Cassandra records its steps on every node it involves, shown under the results';

/** The Enable Tracing switch of the toolbar (in the ⋯ menu it is a checkbox item instead). */
function TracingSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      title={TRACE_TITLE}
      className="flex shrink-0 items-center gap-2 whitespace-nowrap rounded px-1.5 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
    >
      <span
        aria-hidden="true"
        className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
          on ? 'bg-blue-600' : 'bg-slate-300'
        }`}
      >
        {/* ink-50: white in both themes (white itself turns navy in the dark theme). */}
        <span
          className={`inline-block h-3 w-3 rounded-full bg-ink-50 shadow transition-transform ${
            on ? 'translate-x-3.5' : 'translate-x-0.5'
          }`}
        />
      </span>
      Enable Tracing
    </button>
  );
}

/** The levels a statement ran at, as the server reports them. */
function levelsOf(res: QueryResponse): Pick<StatementRun, 'consistency' | 'serialConsistency'> {
  return {
    ...(res.consistency ? { consistency: res.consistency } : {}),
    ...(res.serialConsistency ? { serialConsistency: res.serialConsistency } : {}),
  };
}

/** The trace ID of a statement that ran with tracing on. */
function traceOf(res: QueryResponse): Pick<StatementRun, 'traceId'> {
  return res.success && res.traceId ? { traceId: res.traceId } : {};
}

/**
 * How far the toolbar `ref` has to collapse to fit its width: 0 everything
 * inline, 1 the buttons in the ⋯ menu, 2 the selectors too. Measured, not
 * guessed from breakpoints: each time the width or `content` (what changes
 * the toolbar's width: Next page, Running…, the profile's level) changes, it
 * starts inline and collapses one step at a time while the row overflows.
 * Layout effects run before paint, so the intermediate steps never show.
 */
function useToolbarFit(ref: React.RefObject<HTMLElement | null>, content: unknown[]): number {
  const [width, setWidth] = useState(0);
  const key = JSON.stringify([width, ...content]);
  const [fit, setFit] = useState({ key, level: 0 });
  const level = fit.key === key ? fit.level : 0;

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry?.contentRect.width ?? 0);
      setWidth((w) => (w === next ? w : next));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const overflows = el.scrollWidth > el.clientWidth + 1;
    if (overflows && level < 2) setFit({ key, level: level + 1 });
    else if (fit.key !== key) setFit({ key, level });
  }, [ref, key, level, fit.key]);

  return level;
}
