import { describe, expect, it } from 'vitest';
import { formatDuration, formatRelativeTime } from './time.js';

describe('formatDuration', () => {
  it('uses milliseconds below a second and seconds above', () => {
    expect(formatDuration(12.4)).toBe('12 ms');
    expect(formatDuration(1250)).toBe('1.25 s');
  });
});

describe('formatRelativeTime', () => {
  const now = Date.parse('2026-12-07T12:00:00.000Z');
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();

  it('says how long ago, in the largest unit that fits', () => {
    expect(formatRelativeTime(ago(10), now)).toBe('just now');
    expect(formatRelativeTime(ago(60), now)).toBe('1 minute ago');
    expect(formatRelativeTime(ago(5 * 60), now)).toBe('5 minutes ago');
    expect(formatRelativeTime(ago(3 * 3600), now)).toBe('3 hours ago');
    expect(formatRelativeTime(ago(26 * 3600), now)).toBe('yesterday');
    expect(formatRelativeTime(ago(4 * 86400), now)).toBe('4 days ago');
  });

  it('shows the date after a week, and a future or unparseable time as is', () => {
    expect(formatRelativeTime(ago(10 * 86400), now)).toBe(new Date(now - 10 * 86400 * 1000).toLocaleDateString());
    expect(formatRelativeTime(new Date(now + 60_000).toISOString(), now)).toBe('just now');
    expect(formatRelativeTime('nope', now)).toBe('nope');
  });
});
