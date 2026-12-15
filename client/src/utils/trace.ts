/**
 * Query traces laid out for the trace view and its "Copy as text".
 *
 * Each event's `elapsedMicros` counts from when the request reached the node
 * that recorded it (Cassandra's `source_elapsed`), so the time a step took is
 * the gap to the previous event of the same node, and events are grouped by
 * node: the coordinator first, then the replicas in the order they appear.
 */
import type { QueryTrace, TraceEvent } from '@kassandra/shared';

/** A step that takes at least this share of the trace stands out as slow. */
export const SLOW_STEP_SHARE = 0.2;

export interface TimelineStep {
  event: TraceEvent;
  /** Where the step starts: the previous event's elapsed time on this node (0 for the first). */
  startMicros: number;
  /** How long it took (the gap to the previous event); null when Cassandra didn't record the time. */
  stepMicros: number | null;
  slow: boolean;
}

export interface TimelineNode {
  source: string;
  coordinator: boolean;
  steps: TimelineStep[];
  /** The node's last elapsed time: how long it worked on the request. */
  elapsedMicros: number;
}

export interface Timeline {
  nodes: TimelineNode[];
  /** The time the bars are drawn against: the total duration, or the longest elapsed time if that is longer. */
  scaleMicros: number;
}

export function traceTimeline(trace: QueryTrace): Timeline {
  const bySource = new Map<string, TraceEvent[]>();
  for (const event of trace.events) bySource.set(event.source, [...(bySource.get(event.source) ?? []), event]);
  const sources = [...bySource.keys()].sort(
    (a, b) => Number(b === trace.coordinator) - Number(a === trace.coordinator),
  );
  const maxElapsed = Math.max(0, ...trace.events.map((e) => e.elapsedMicros ?? 0));
  const scaleMicros = Math.max(1, trace.durationMicros, maxElapsed);

  const nodes = sources.map((source): TimelineNode => {
    let previous = 0;
    const steps = bySource.get(source)!.map((event): TimelineStep => {
      const startMicros = previous;
      if (event.elapsedMicros === null) return { event, startMicros, stepMicros: null, slow: false };
      const stepMicros = Math.max(0, event.elapsedMicros - previous);
      previous = Math.max(previous, event.elapsedMicros);
      return { event, startMicros, stepMicros, slow: stepMicros >= SLOW_STEP_SHARE * scaleMicros };
    });
    return { source, coordinator: source === trace.coordinator, steps, elapsedMicros: previous };
  });
  return { nodes, scaleMicros };
}

/** `850 µs`, `1.83 ms`, `1.25 s`. */
export function formatMicros(micros: number): string {
  if (micros < 1000) return `${Math.round(micros)} µs`;
  if (micros < 1_000_000) return `${(micros / 1000).toFixed(2)} ms`;
  return `${(micros / 1_000_000).toFixed(2)} s`;
}

/** The trace as plain text, one line per event, grouped by node like the trace view. */
export function traceToText(trace: QueryTrace): string {
  const { nodes } = traceTimeline(trace);
  const lines = [
    `Trace ${trace.id}`,
    `Request: ${trace.requestType}`,
    `Coordinator: ${trace.coordinator}`,
    `Duration: ${formatMicros(trace.durationMicros)}`,
  ];
  if (trace.startedAt) lines.push(`Started: ${trace.startedAt}`);
  if (trace.clientAddress) lines.push(`Client: ${trace.clientAddress}`);
  for (const [name, value] of Object.entries(trace.parameters)) lines.push(`Parameter ${name}: ${value}`);
  for (const node of nodes) {
    lines.push('', `${node.source}${node.coordinator ? ' (coordinator)' : ''}`);
    for (const { event, stepMicros, slow } of node.steps) {
      const elapsed = event.elapsedMicros === null ? '?' : formatMicros(event.elapsedMicros);
      const step = stepMicros === null ? '' : `+${formatMicros(stepMicros)}`;
      lines.push(
        `  ${elapsed.padStart(9)}  ${step.padStart(10)}  ${event.activity} [${event.thread}]${slow ? '  (slow)' : ''}`,
      );
    }
  }
  if (nodes.length === 0) lines.push('', 'No events recorded.');
  return `${lines.join('\n')}\n`;
}
