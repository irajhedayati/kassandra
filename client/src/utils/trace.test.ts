import { describe, expect, it } from 'vitest';
import type { QueryTrace, TraceEvent } from '@kassandra/shared';
import { formatMicros, traceTimeline, traceToText } from './trace.js';

let seq = 0;
const ev = (source: string, elapsedMicros: number | null, activity = `step ${seq}`): TraceEvent => ({
  id: `e${++seq}`,
  source,
  thread: source === '10.0.0.1' ? 'Native-Transport-Requests-1' : 'ReadStage-2',
  elapsedMicros,
  activity,
});

const trace = (events: TraceEvent[], overrides: Partial<QueryTrace> = {}): QueryTrace => ({
  id: '1d0b5d70-bb2c-11f0-9a5c-3f1e2a6b7c8d',
  coordinator: '10.0.0.1',
  requestType: 'Execute CQL3 query',
  parameters: { query: 'SELECT * FROM ks.t', consistency_level: 'QUORUM' },
  startedAt: '2026-12-15T10:00:00.000Z',
  durationMicros: 1000,
  clientAddress: '10.0.0.9',
  events,
  ...overrides,
});

describe('traceTimeline', () => {
  it('groups the events by node, the coordinator first, each step lasting until the next event', () => {
    const t = trace([ev('10.0.0.2', 300), ev('10.0.0.1', 100), ev('10.0.0.2', 400), ev('10.0.0.1', 900)]);

    const { nodes, scaleMicros } = traceTimeline(t);

    expect(scaleMicros).toBe(1000);
    expect(nodes.map((n) => [n.source, n.coordinator, n.elapsedMicros])).toEqual([
      ['10.0.0.1', true, 900],
      ['10.0.0.2', false, 400],
    ]);
    expect(nodes[0]!.steps.map((s) => [s.startMicros, s.stepMicros, s.slow])).toEqual([
      [0, 100, false],
      [100, 800, true],
    ]);
    expect(nodes[1]!.steps.map((s) => [s.startMicros, s.stepMicros, s.slow])).toEqual([
      [0, 300, true],
      [300, 100, false],
    ]);
  });

  it('keeps a step without an elapsed time, timing the next one from the last known', () => {
    const { nodes } = traceTimeline(trace([ev('10.0.0.1', 100), ev('10.0.0.1', null), ev('10.0.0.1', 150)]));

    expect(nodes[0]!.steps.map((s) => [s.startMicros, s.stepMicros])).toEqual([
      [0, 100],
      [100, null],
      [100, 50],
    ]);
  });

  it('draws against the longest elapsed time when a node outlasts the reported duration', () => {
    expect(traceTimeline(trace([ev('10.0.0.2', 5000)], { durationMicros: 2000 })).scaleMicros).toBe(5000);
    expect(traceTimeline(trace([], { durationMicros: 0 })).scaleMicros).toBe(1);
  });
});

describe('formatMicros', () => {
  it('picks µs, ms or s', () => {
    expect(formatMicros(850)).toBe('850 µs');
    expect(formatMicros(1834)).toBe('1.83 ms');
    expect(formatMicros(1_250_000)).toBe('1.25 s');
  });
});

describe('traceToText', () => {
  it('writes the summary and one line per event, grouped by node', () => {
    const t = trace([
      ev('10.0.0.1', 120, 'Parsing SELECT * FROM ks.t'),
      ev('10.0.0.2', 640, 'Read 1 live rows and 0 tombstone cells'),
      ev('10.0.0.1', null, 'Request complete'),
    ]);

    expect(traceToText(t)).toBe(
      [
        'Trace 1d0b5d70-bb2c-11f0-9a5c-3f1e2a6b7c8d',
        'Request: Execute CQL3 query',
        'Coordinator: 10.0.0.1',
        'Duration: 1.00 ms',
        'Started: 2026-12-15T10:00:00.000Z',
        'Client: 10.0.0.9',
        'Parameter query: SELECT * FROM ks.t',
        'Parameter consistency_level: QUORUM',
        '',
        '10.0.0.1 (coordinator)',
        '     120 µs     +120 µs  Parsing SELECT * FROM ks.t [Native-Transport-Requests-1]',
        '          ?              Request complete [Native-Transport-Requests-1]',
        '',
        '10.0.0.2',
        '     640 µs     +640 µs  Read 1 live rows and 0 tombstone cells [ReadStage-2]  (slow)',
        '',
      ].join('\n'),
    );
  });

  it('says so when there are no events', () => {
    expect(traceToText(trace([], { startedAt: null, clientAddress: null, parameters: {} }))).toBe(
      'Trace 1d0b5d70-bb2c-11f0-9a5c-3f1e2a6b7c8d\nRequest: Execute CQL3 query\nCoordinator: 10.0.0.1\nDuration: 1.00 ms\n\nNo events recorded.\n',
    );
  });
});
