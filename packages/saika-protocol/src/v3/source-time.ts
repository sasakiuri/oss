// SPDX-License-Identifier: MIT
import type { SourceLocalTime } from '../../contracts/v3/wire';

const wallTime =
  /^(\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?)(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/;
const signedOffset = /^([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/;

function offsetMillis(offset: string) {
  const parts = signedOffset.exec(offset);
  if (!parts) return NaN;
  const seconds = Number(parts[2]) * 3600 + Number(parts[3]) * 60 + Number(parts[4] ?? 0);
  return (parts[1] === '-' ? -1 : 1) * seconds * 1000;
}

function localMillis(local: string) {
  const millis = Date.parse(local + 'Z');
  // Date.parse normalizes invalid month ends, including February 30.
  return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 10) === local.slice(0, 10) ? millis : NaN;
}

/** Whole milliseconds of a UTC timestamp ending in Z, discarding only finer fractional digits. */
export function utcMilliseconds(value: string): number {
  // V8 may shift leading zeroes out of fractions longer than nine digits (e.g. .00012340000).
  return Date.parse(value.replace(/(\.\d{3})\d+Z$/, '$1Z'));
}

/** Compare a saved source clock to its instant using the offset actually recorded at intake. */
export function matchesSourceTime(instant: string | null, source?: SourceLocalTime) {
  return (
    !source ||
    (instant !== null &&
      !/\.\d{3}0*[1-9]/.test(instant) &&
      utcMilliseconds(instant) === localMillis(source.localTime) - offsetMillis(source.offset))
  );
}

export function sourceTimeCandidates(value: string, timeZone: string) {
  const parts = wallTime.exec(value);
  const local = parts ? localMillis(parts[1]!) : NaN;
  if (!parts || !Number.isFinite(local))
    throw new Error('Enter a valid local date and time, with a UTC offset when needed.');
  const localTime = parts[1]!;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' });
  } catch {
    throw new Error('Enter the source time zone, for example America/New_York or Asia/Tokyo.');
  }
  function offsetAt(millis: number) {
    const name = formatter.formatToParts(millis).find((part) => part.type === 'timeZoneName')!.value;
    return name === 'GMT' ? '+00:00' : name.slice(3);
  }
  const explicit = parts[2] === 'Z' ? '+00:00' : parts[2];
  // Probe both sides of a zone transition, including whole-day changes, then
  // verify each candidate against the zone at its actual UTC instant.
  const day = 86400000;
  const offsets = explicit ? [explicit] : new Set([offsetAt(local - day), offsetAt(local), offsetAt(local + day)]);
  const candidates = [];
  for (const offset of offsets) {
    const millis = local - offsetMillis(offset);
    // Intl omits zero seconds. Compare like spellings but retain the recorded offset as evidence.
    const expected = offset.length === 9 && offset.endsWith(':00') ? offset.slice(0, 6) : offset;
    if (offsetAt(millis) !== expected) continue;
    const instant = new Date(millis).toISOString();
    if (!/^\d{4}-/.test(instant)) throw new Error('The UTC year must be between 0000 and 9999.');
    candidates.push({ instant, source: { localTime, timeZone, offset } });
  }
  if (candidates.length) return candidates;
  throw new Error(
    explicit
      ? 'The supplied UTC offset does not match ' + timeZone + ' at this time.'
      : localTime + ' does not exist in ' + timeZone + '.',
  );
}

export function resolveSourceTime(value: string, timeZone: string) {
  const candidates = sourceTimeCandidates(value, timeZone);
  if (candidates.length === 1) return candidates[0]!;
  throw new Error(value + ' occurs twice in ' + timeZone + '. Select the original UTC offset.');
}
