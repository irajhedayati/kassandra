/**
 * Consistency level names (as profiles and the CQL API use them) to the
 * cassandra-driver constants.
 */
import { types as driverTypes } from 'cassandra-driver';
import { isConsistencyLevel, type ConnectionProfile, type ConsistencyLevel } from '@kassandra/shared';

// cassandra-driver exposes the constants on `types.consistencies`, keyed by
// camelCase name (localOne, quorum, ...).
const DRIVER_KEYS: Record<ConsistencyLevel, keyof typeof driverTypes.consistencies> = {
  ANY: 'any',
  ONE: 'one',
  TWO: 'two',
  THREE: 'three',
  QUORUM: 'quorum',
  ALL: 'all',
  LOCAL_QUORUM: 'localQuorum',
  EACH_QUORUM: 'eachQuorum',
  SERIAL: 'serial',
  LOCAL_SERIAL: 'localSerial',
  LOCAL_ONE: 'localOne',
};

/** The driver constant for a consistency level. */
export function driverConsistency(level: ConsistencyLevel): number {
  return driverTypes.consistencies[DRIVER_KEYS[level]];
}

/** The profile's consistency level; LOCAL_ONE when it holds an unknown value (older or hand-edited configs). */
export function profileConsistency(profile: Pick<ConnectionProfile, 'consistency_level'>): ConsistencyLevel {
  return isConsistencyLevel(profile.consistency_level) ? profile.consistency_level : 'LOCAL_ONE';
}
