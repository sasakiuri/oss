// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { reviewFiledTimetable } from '../src/records/procedures/filed-timetable.mjs';

test('finds overlapping event windows per person in the filed timetable', () => {
  const meetId = randomUUID(),
    personId = randomUUID(),
    otherPerson = randomUUID();
  const a = randomUUID(),
    b = randomUUID(),
    c = randomUUID();
  const slot = (eventId, start, end, person = personId) => ({
    eventId,
    personId: person,
    startsAt: '2026-11-13T10:' + start + 'Z',
    endsAt: '2026-11-13T10:' + end + 'Z',
  });
  const outer = slot(a, '00:00', '20:00');
  const inner = slot(b, '01:00', '02:00');
  const edge = slot(c, '19:59.9999', '20:00.00010');
  const next = slot(b, '20:00.0001000', '22:00');
  const other = slot(b, '10:00', '12:00', otherPerson);
  const sameEvent = slot(a, '12:00', '13:00');
  const scope = { meetId, coverage: 'EVENTS', eventIds: [a, b, c] };
  const filed = { meetId, scheduleRevision: '4', slots: [inner, next, outer, sameEvent, other, edge] };
  const result = reviewFiledTimetable(filed, scope);
  assert.equal(result.state, 'OFFICIAL_REVIEW_REQUIRED');
  assert.equal(result.scheduleRevision, '4');
  assert.deepEqual(result.conflicts, [{ personId, slots: [outer, inner, edge] }]);
  assert.deepEqual(filed.slots, [inner, next, outer, sameEvent, other, edge]);
  assert.equal(
    reviewFiledTimetable({ ...filed, slots: [sameEvent, outer, next, other] }, scope).state,
    'NO_OVERLAP_IN_FILED_TIMETABLE',
  );
  for (const slots of [
    [{ ...outer, endsAt: outer.startsAt }],
    [{ ...outer, startsAt: outer.endsAt }],
    [{ ...outer, eventId: randomUUID() }],
  ]) {
    assert.throws(() => reviewFiledTimetable({ ...filed, slots }, scope));
  }
  assert.throws(() => reviewFiledTimetable({ ...filed, meetId: randomUUID() }, scope));
});
