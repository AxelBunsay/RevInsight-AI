import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { formatManilaDate, getManilaDayRange, parseManilaDate } = require('../utils/manilaDate');

describe('Manila date handling', () => {
  it('uses the requested calendar day across UTC date boundaries', () => {
    const range = getManilaDayRange('2026-03-01');

    expect(range.start.toISOString()).toBe('2026-02-28T16:00:00.000Z');
    expect(range.end.toISOString()).toBe('2026-03-01T16:00:00.000Z');
    expect(formatManilaDate(new Date(range.end.getTime() - 1))).toBe('2026-03-01');
  });

  it('rejects invalid calendar dates', () => {
    expect(parseManilaDate('2026-02-30')).toBeNull();
    expect(getManilaDayRange('01-03-2026')).toBeNull();
  });
});