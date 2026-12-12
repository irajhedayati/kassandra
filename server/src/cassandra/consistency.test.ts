import { describe, expect, it } from 'vitest';
import { types } from 'cassandra-driver';
import { CONSISTENCY_LEVELS, type ConsistencyLevel } from '@kassandra/shared';
import { driverConsistency, profileConsistency } from './consistency.js';

describe('driverConsistency', () => {
  it('maps every level to its driver constant', () => {
    const expected: Record<ConsistencyLevel, number> = {
      ANY: types.consistencies.any,
      ONE: types.consistencies.one,
      TWO: types.consistencies.two,
      THREE: types.consistencies.three,
      QUORUM: types.consistencies.quorum,
      ALL: types.consistencies.all,
      LOCAL_QUORUM: types.consistencies.localQuorum,
      EACH_QUORUM: types.consistencies.eachQuorum,
      SERIAL: types.consistencies.serial,
      LOCAL_SERIAL: types.consistencies.localSerial,
      LOCAL_ONE: types.consistencies.localOne,
    };
    for (const level of CONSISTENCY_LEVELS) expect(driverConsistency(level)).toBe(expected[level]);
  });

  it('gives each level a distinct, defined constant', () => {
    const codes = CONSISTENCY_LEVELS.map(driverConsistency);
    expect(codes.every((c) => typeof c === 'number')).toBe(true);
    expect(new Set(codes).size).toBe(CONSISTENCY_LEVELS.length);
  });
});

describe('profileConsistency', () => {
  it("is the profile's level", () => {
    expect(profileConsistency({ consistency_level: 'QUORUM' })).toBe('QUORUM');
  });

  it('falls back to LOCAL_ONE for an unknown value', () => {
    expect(profileConsistency({ consistency_level: 'quorum' as ConsistencyLevel })).toBe('LOCAL_ONE');
  });
});
