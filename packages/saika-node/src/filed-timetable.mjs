// SPDX-License-Identifier: MIT
import { validateRecord } from './wire.mjs';

// Input is validated UTC. Dropping trailing zeroes preserves fractional precision across comparisons.
function instant(value) {
  const utc = value.slice(0, -1).toUpperCase().replace(' ', 'T');
  const point = utc.indexOf('.');
  if (point < 0) return utc;
  let end = utc.length;
  while (utc[end - 1] === '0') end--;
  return utc.slice(0, end === point + 1 ? point : end);
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function overlappingSlots(slots) {
  const byStart = slots.toSorted(
    (a, b) => compare(a.start, b.start) || compare(a.end, b.end) || compare(a.slot.eventId, b.slot.eventId),
  );
  const affected = new Set();
  let index = 0,
    longest,
    alternate;
  for (const current of slots.toSorted((a, b) => compare(a.end, b.end))) {
    // Among starts before this end, only the furthest end from a different event is needed.
    while (index < byStart.length && byStart[index].start < current.end) {
      const item = byStart[index++];
      if (!longest || item.end > longest.end) {
        if (longest?.slot.eventId !== item.slot.eventId) alternate = longest;
        longest = item;
      } else if (item.slot.eventId !== longest.slot.eventId && (!alternate || item.end > alternate.end)) {
        alternate = item;
      }
    }
    const witness = longest.slot.eventId === current.slot.eventId ? alternate : longest;
    if (witness && witness.end > current.start) affected.add(current);
  }
  return byStart.filter((entry) => affected.has(entry)).map((entry) => entry.slot);
}

export function reviewFiledTimetable(record, scope) {
  const { meetId, scheduleRevision, slots } = validateRecord('FiledAthleteTimetable', record);
  if (meetId !== scope.meetId || !['MEET', 'EVENTS'].includes(scope.coverage))
    throw new Error('The filed timetable requires its meet or event receipt scope.');
  const events = new Set(scope.eventIds);
  const people = new Map();
  for (const slot of slots) {
    if (scope.coverage === 'EVENTS' && !events.has(slot.eventId))
      throw new Error('The timetable includes an event outside the selected receipt.');
    const start = instant(slot.startsAt),
      end = instant(slot.endsAt);
    if (end <= start) throw new Error('Each timetable slot must end after its start.');
    if (!people.has(slot.personId)) people.set(slot.personId, []);
    people.get(slot.personId).push({ slot, start, end });
  }
  const conflicts = [];
  for (const [personId, entries] of people) {
    const overlapping = overlappingSlots(entries);
    if (overlapping.length) conflicts.push({ personId, slots: overlapping });
  }
  return {
    meetId,
    scheduleRevision,
    state: conflicts.length ? 'OFFICIAL_REVIEW_REQUIRED' : 'NO_OVERLAP_IN_FILED_TIMETABLE',
    conflicts,
  };
}
