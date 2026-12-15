import { describe, expect, it, vi } from 'vitest';
import { types } from 'cassandra-driver';
import { isTraceId, readTrace, type TraceClient } from './trace.js';

const ID = '1d0b5d70-bb2c-11f0-9a5c-3f1e2a6b7c8d';

const clientWith = (trace: unknown): TraceClient =>
  ({ execute: vi.fn(), metadata: { getTrace: vi.fn().mockResolvedValue(trace) } }) as unknown as TraceClient;

describe('isTraceId', () => {
  it('accepts UUIDs only', () => {
    expect(isTraceId(ID)).toBe(true);
    expect(isTraceId(ID.toUpperCase())).toBe(true);
    expect(isTraceId('1d0b5d70bb2c11f09a5c3f1e2a6b7c8d')).toBe(false);
    expect(isTraceId(`${ID}' OR 1=1`)).toBe(false);
  });
});

describe('readTrace', () => {
  it('maps the default driver encoding and missing values', async () => {
    const lookup = await readTrace(
      clientWith({
        requestType: 'Execute CQL3 prepared query',
        coordinator: '10.0.0.1',
        // A plain object, as the driver returns maps without the `encoding.map` option.
        parameters: { page_size: '100' },
        startedAt: types.Long.fromNumber(Date.parse('2026-12-15T10:00:00.000Z')),
        duration: 42,
        clientAddress: null,
        events: [{ id: 'e1', activity: 'Request complete', source: '10.0.0.1', elapsed: null, thread: 'T' }],
      }),
      ID,
    );

    expect(lookup).toEqual({
      ready: true,
      trace: {
        id: ID,
        coordinator: '10.0.0.1',
        requestType: 'Execute CQL3 prepared query',
        parameters: { page_size: '100' },
        startedAt: '2026-12-15T10:00:00.000Z',
        durationMicros: 42,
        clientAddress: null,
        events: [{ id: 'e1', source: '10.0.0.1', thread: 'T', elapsedMicros: null, activity: 'Request complete' }],
      },
    });
  });

  it('handles a trace without parameters, start time or events', async () => {
    const lookup = await readTrace(
      clientWith({ requestType: 'Execute batch of CQL3 queries', coordinator: '10.0.0.1', duration: 7 }),
      ID,
    );

    expect(lookup).toMatchObject({
      ready: true,
      trace: { parameters: {}, startedAt: null, durationMicros: 7, clientAddress: null, events: [] },
    });
  });
});
