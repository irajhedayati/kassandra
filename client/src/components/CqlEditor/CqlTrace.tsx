/**
 * The trace of one statement of a traced CQL run, under the results: the
 * coordinator, total duration and request, then a timeline of the events
 * grouped by node (the coordinator first), each with its elapsed time, the
 * time the step took, a bar placed on the trace's time scale, the activity and
 * the thread. Steps that take a large share of the trace stand out (see
 * `utils/trace.ts`). Copy as text puts the same on the clipboard.
 *
 * Cassandra writes traces in the background: right after the statement the
 * server may answer "not ready yet", shown with a Retry button.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { QueryTrace, TraceLookup } from '@kassandra/shared';
import { fetchTrace } from '../../api/cql.js';
import { formatMicros, traceTimeline, traceToText } from '../../utils/trace.js';

interface Props {
  traceId: string;
  /** Which statement it traces, e.g. `#2 SELECT`. */
  label: string;
  onClose: () => void;
}

export function CqlTrace({ traceId, label, onClose }: Props) {
  // A finished trace never changes; "not ready yet" is replaced by Retry.
  const query = useQuery<TraceLookup>({
    queryKey: ['cqlTrace', traceId],
    queryFn: () => fetchTrace(traceId),
    staleTime: Infinity,
    retry: false,
  });
  const trace = query.data?.ready ? query.data.trace : null;
  const retry = (
    <button type="button" onClick={() => void query.refetch()} className={BUTTON_CLASS}>
      Retry
    </button>
  );

  return (
    <section aria-label={`Trace of ${label}`} className="space-y-2 rounded border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-700">
          Trace <span className="font-mono text-xs font-normal text-slate-500">{label}</span>
        </h3>
        <div className="flex items-center gap-2">
          {trace && <CopyTrace trace={trace} />}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close trace"
            title="Close trace"
            className="rounded px-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700"
          >
            ×
          </button>
        </div>
      </div>

      {query.isFetching ? (
        <p className="flex items-center gap-2 text-sm text-slate-500" role="status">
          <span
            className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
            aria-hidden="true"
          />
          Loading trace… Cassandra writes it in the background, which can take a few seconds.
        </p>
      ) : query.isError ? (
        <div className="flex items-center justify-between gap-3 rounded border border-red-300 dark:border-red-800 bg-red-50 px-3 py-2 text-sm text-red-800 dark:text-red-200">
          <span>{query.error instanceof Error ? query.error.message : String(query.error)}</span>
          {retry}
        </div>
      ) : query.data && !query.data.ready ? (
        <div className="flex items-center justify-between gap-3 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
          <span>{query.data.message}</span>
          {retry}
        </div>
      ) : trace ? (
        <TraceDetails trace={trace} />
      ) : null}
    </section>
  );
}

function TraceDetails({ trace }: { trace: QueryTrace }) {
  const { nodes, scaleMicros } = traceTimeline(trace);
  const parameters = Object.entries(trace.parameters);
  const percent = (micros: number) => `${Math.min(100, (micros / scaleMicros) * 100)}%`;

  return (
    <>
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <Fact term="Coordinator" value={trace.coordinator} mono />
        <Fact term="Duration" value={formatMicros(trace.durationMicros)} />
        <Fact term="Request" value={trace.requestType} />
        {trace.startedAt && <Fact term="Started" value={new Date(trace.startedAt).toLocaleString()} />}
        <Fact term="Nodes" value={String(nodes.length)} />
        <Fact term="Events" value={String(trace.events.length)} />
      </dl>
      {parameters.length > 0 && (
        <details className="text-xs text-slate-600">
          <summary className="cursor-pointer select-none">Parameters ({parameters.length})</summary>
          <dl className="mt-1 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 font-mono">
            {parameters.map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-slate-500">{name}</dt>
                <dd className="whitespace-pre-wrap break-all text-slate-800">{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}

      {nodes.length === 0 ? (
        <p className="text-sm text-slate-500">No events recorded.</p>
      ) : (
        <div className="overflow-auto rounded border border-slate-200">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-600">
              <tr>
                <th className="px-3 py-1.5 text-right font-medium">Elapsed</th>
                <th className="px-3 py-1.5 text-right font-medium">Step</th>
                <th className="px-3 py-1.5 font-medium">
                  <span className="sr-only">Timeline</span>
                </th>
                <th className="px-3 py-1.5 font-medium">Activity</th>
                <th className="px-3 py-1.5 font-medium">Thread</th>
              </tr>
            </thead>
            {nodes.map((node) => (
              <tbody key={node.source} aria-label={`Events on ${node.source}`}>
                <tr className="border-t border-slate-200 bg-slate-100">
                  <th colSpan={5} scope="rowgroup" className="px-3 py-1 text-xs font-medium text-slate-700">
                    <span className="font-mono">{node.source}</span>
                    {node.coordinator && <span className="ml-1.5 text-slate-500">(coordinator)</span>}
                    <span className="ml-2 font-normal text-slate-500">
                      {node.steps.length} {node.steps.length === 1 ? 'event' : 'events'} ·{' '}
                      {formatMicros(node.elapsedMicros)}
                    </span>
                  </th>
                </tr>
                {node.steps.map(({ event, startMicros, stepMicros, slow }) => (
                  <tr
                    key={event.id}
                    data-slow={slow || undefined}
                    title={slow ? 'Slow step: a large share of the trace' : undefined}
                    className={`border-t border-slate-100 align-top ${
                      slow ? 'bg-amber-50 text-amber-800 dark:text-amber-200' : 'text-slate-800'
                    }`}
                  >
                    <td className="whitespace-nowrap px-3 py-1 text-right font-mono text-xs">
                      {event.elapsedMicros === null ? '?' : formatMicros(event.elapsedMicros)}
                    </td>
                    <td className={`whitespace-nowrap px-3 py-1 text-right font-mono text-xs ${slow ? 'font-semibold' : ''}`}>
                      {stepMicros === null ? '' : `+${formatMicros(stepMicros)}`}
                    </td>
                    <td className="w-40 min-w-28 px-3 py-1.5" aria-hidden="true">
                      <div className="relative h-2.5 rounded-sm bg-slate-100">
                        {stepMicros !== null && (
                          <div
                            className={`absolute inset-y-0 min-w-0.5 rounded-sm ${slow ? 'bg-amber-500' : 'bg-blue-500'}`}
                            style={{ left: percent(startMicros), width: percent(stepMicros) }}
                          />
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-1 text-xs">{event.activity}</td>
                    <td className="whitespace-nowrap px-3 py-1 font-mono text-xs text-slate-500">{event.thread}</td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </>
  );
}

function Fact({ term, value, mono = false }: { term: string; value: string; mono?: boolean }) {
  return (
    <div className="flex gap-1.5">
      <dt className="text-slate-500">{term}</dt>
      <dd className={`text-slate-800 ${mono ? 'font-mono text-xs leading-5' : ''}`}>{value}</dd>
    </div>
  );
}

function CopyTrace({ trace }: { trace: QueryTrace }) {
  const [status, setStatus] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(traceToText(trace));
      setStatus('Copied');
    } catch {
      setStatus('Copy failed');
    }
    setTimeout(() => setStatus(null), 1500);
  };
  return (
    <span className="flex items-center gap-2">
      {status && <span className="text-xs text-slate-500">{status}</span>}
      <button type="button" onClick={() => void copy()} className={BUTTON_CLASS}>
        Copy as text
      </button>
    </span>
  );
}

const BUTTON_CLASS =
  'shrink-0 rounded border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-100';
