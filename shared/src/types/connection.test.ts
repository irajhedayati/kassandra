import { describe, expect, it } from 'vitest';
import { CONSISTENCY_LEVELS, DEFAULT_PROFILE, isConsistencyLevel } from './connection.js';

describe('isConsistencyLevel', () => {
  it('accepts every level, by its exact name', () => {
    for (const level of CONSISTENCY_LEVELS) expect(isConsistencyLevel(level)).toBe(true);
    expect(isConsistencyLevel(DEFAULT_PROFILE.consistency_level)).toBe(true);
  });

  it('rejects anything else', () => {
    expect(isConsistencyLevel('quorum')).toBe(false);
    expect(isConsistencyLevel('LOCAL_TWO')).toBe(false);
    expect(isConsistencyLevel(1)).toBe(false);
    expect(isConsistencyLevel(undefined)).toBe(false);
  });
});
