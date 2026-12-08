/** Durations and "how long ago" for the CQL editor and its history. */

/** `850 ms`, `1.25 s`. */
export function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['minute', 60],
  ['hour', 60 * 60],
  ['day', 24 * 60 * 60],
];

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/**
 * `just now`, `5 minutes ago`, `3 hours ago`, `yesterday`, `4 days ago`; older
 * than a week, the date. `iso` is an ISO 8601 time; `now` is for tests.
 */
export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 45) return 'just now';
  if (seconds >= 7 * 24 * 60 * 60) return new Date(time).toLocaleDateString();
  let [unit, size] = UNITS[0]!;
  for (const [u, s] of UNITS) if (seconds >= s) [unit, size] = [u, s];
  return relative.format(-Math.max(1, Math.round(seconds / size)), unit);
}
