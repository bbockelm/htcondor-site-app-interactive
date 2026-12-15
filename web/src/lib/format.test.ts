import { describe, expect, it } from 'vitest';
import { formatDuration, formatElapsed } from './format';

describe('time in words', () => {
  it('says how long a wait has been', () => {
    expect(formatDuration(30_000)).toBe('under a minute');
    expect(formatDuration(4 * 60_000)).toBe('4 min');
    expect(formatDuration(65 * 60_000)).toBe('1 h 5 min');
    expect(formatDuration(120 * 60_000)).toBe('2 h');
    expect(formatDuration(26 * 3600_000)).toBe('1 day');
    expect(formatDuration(50 * 3600_000)).toBe('2 days');
    expect(formatDuration(-5)).toBe('under a minute');
  });

  it('runs a clock', () => {
    expect(formatElapsed(42_000)).toBe('0:42');
    expect(formatElapsed(725_000)).toBe('12:05');
    expect(formatElapsed(3_723_000)).toBe('1:02:03');
  });
});
