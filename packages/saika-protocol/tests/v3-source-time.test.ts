// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { matchesSourceTime, resolveSourceTime } from '../src/v3/source-time';

describe('source calendar times', () => {
  it('matches padded millisecond instants only to the original local time', () => {
    const { source } = resolveSourceTime('2026-07-01T09:05:20.001', 'Asia/Kathmandu');
    const other = resolveSourceTime('2026-07-01T09:05:20.100', 'Asia/Kathmandu');
    const padded = '2026-07-01T03:20:20.00100000000Z';
    expect(matchesSourceTime(padded, source)).toBe(true);
    expect(matchesSourceTime(padded, other.source)).toBe(false);
    expect(matchesSourceTime('2026-07-01T03:20:20.00100000001Z', source)).toBe(false);
  });
  it('resolves ordinary local times independently of the display locale and process timezone', () => {
    const nepal = resolveSourceTime('2026-07-01T09:05:20.250', 'Asia/Kathmandu');
    expect(nepal.instant).toBe('2026-07-01T03:20:20.250Z');
    expect(matchesSourceTime('2026-07-01T03:20:20.250001Z', nepal.source)).toBe(false);
    expect(matchesSourceTime('2026-07-01T03:20:20.250000Z', nepal.source)).toBe(true);
    expect(nepal.source.offset).toBe('+05:45');
    expect(matchesSourceTime(nepal.instant, nepal.source)).toBe(true);
    expect(matchesSourceTime('2026-07-01T09:05:20.250Z', nepal.source)).toBe(false);
    expect(resolveSourceTime('2026-07-01T03:20Z', 'UTC').instant).toBe('2026-07-01T03:20:00.000Z');
  });
  it('resolves both sides of a half-hour fold and rejects a skipped calendar day', () => {
    expect(() => resolveSourceTime('2026-04-05T01:45', 'Australia/Lord_Howe')).toThrow(/occurs twice/);
    const first = resolveSourceTime('2026-04-05T01:45+11:00', 'Australia/Lord_Howe');
    const second = resolveSourceTime('2026-04-05T01:45+10:30', 'Australia/Lord_Howe');
    expect(Date.parse(second.instant) - Date.parse(first.instant)).toBe(1800000);
    expect(() => resolveSourceTime('2011-12-30T12:00', 'Pacific/Apia')).toThrow(/does not exist/);
  });
  it('refuses invalid calendar dates, unknown zones and contradictory explicit offsets', () => {
    expect(() => resolveSourceTime('2026-02-30T08:00', 'UTC')).toThrow();
    expect(() => resolveSourceTime('2026-01-01T08:00', 'Missing/Zone')).toThrow();
    expect(() => resolveSourceTime('2026-01-01T08:00+04:00', 'Asia/Tokyo')).toThrow();
    expect(matchesSourceTime(null)).toBe(true);
  });
});
