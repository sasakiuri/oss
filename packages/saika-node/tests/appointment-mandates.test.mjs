// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The two readers of an official's mandate: requireAppointment for grants that pin an appointment and its
// generation, and the procedure store's readers for procedure officials, whose grants name only the person.
// Both read the appointment's current generation with the functions delegated to it, and the same term.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { requireAppointment } from '../src/authority-registry.mjs';
import { migrateLedger } from '../src/ledger/schema.mjs';
import { activeAppointment, mandated, officialAppointments } from '../src/records/procedures/procedure-mandates.mjs';

const hour = 3600000;
const t0 = Date.parse('2026-12-01T09:00:00.000Z');
const at = (ms) => new Date(t0 + ms).toISOString();

function registry(t, delegatedFrom = at(hour)) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateLedger(db);
  const workspaceId = randomUUID(),
    meetId = randomUUID(),
    eventId = randomUUID();
  const scope = (coverage, eventIds = []) => ({
    meetId,
    coverage,
    eventIds,
    roundIds: [],
    cellIds: [],
    attemptIds: [],
  });
  const meet = scope('MEET'),
    event = scope('EVENTS', [eventId]),
    otherEvent = scope('EVENTS', [randomUUID()]);
  const insert = (kind, id, version, record) =>
    db
      .prepare('INSERT INTO authority_registry VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        workspaceId,
        meetId,
        kind,
        id,
        version,
        'authority',
        'principal',
        'operation',
        kind + ':' + id + ':' + version,
        at(0),
        '{}',
        JSON.stringify(record),
        Buffer.from('{}'),
      );
  const document = {
    documentId: randomUUID(),
    documentDigest: 'sha256:' + 'a'.repeat(64),
    edition: '1',
    applicabilityId: randomUUID(),
    verification: 'EVENT_ADOPTED',
  };
  const manifest = { manifestId: randomUUID(), revision: '1', activation: 'VERIFIED_FOR_EVENT', scope: meet };
  insert('rules', manifest.manifestId, 1, { ...manifest, documents: [document] });
  const appointment = (personId, generation, eligibleFunctions, changes = {}) => ({
    appointmentId: randomUUID(),
    personId,
    generation,
    role: 'JURY',
    scope: meet,
    validFrom: at(0),
    validUntil: at(10 * hour),
    eligibleFunctions,
    ...changes,
  });
  // The deputy's appointment is in its second generation, which ends after five hours.
  const deputy = appointment(randomUUID(), '1', ['IssueDecision']);
  insert('appointments', deputy.appointmentId, 1, deputy);
  const current = { ...deputy, generation: '2', endedAt: at(5 * hour) };
  insert('appointments', deputy.appointmentId, 2, current);
  const chief = appointment(randomUUID(), '1', ['IssueDecision', 'RecordTechnicalMeeting']);
  insert('appointments', chief.appointmentId, 1, chief);
  // The chief delegates RecordTechnicalMeeting to the deputy's current generation, for one event, from the first
  // to the third hour.
  const delegationId = randomUUID();
  insert('delegations', delegationId, 1, {
    terms: {
      delegationId,
      delegatingPersonId: chief.personId,
      parentGeneration: '1',
      delegateGeneration: '2',
      scope: event,
      validFrom: delegatedFrom,
      mayRedelegate: false,
      manifestId: manifest.manifestId,
      manifestRevision: '1',
    },
    parentAppointmentId: chief.appointmentId,
    delegateAppointmentId: deputy.appointmentId,
    permittedFunctions: ['RecordTechnicalMeeting'],
    validUntil: at(3 * hour),
    ruleRefs: [{ ...document, clause: '4.1' }],
  });
  return { db, workspaceId, meetId, meet, event, otherEvent, deputy: current, chief };
}

test('a pinned appointment gives its own and its delegated functions within their terms and scopes', (t) => {
  const { db, workspaceId, meetId, meet, event, otherEvent, deputy } = registry(t);
  const actor = {
    workspaceId,
    meetId,
    appointmentId: deputy.appointmentId,
    personId: deputy.personId,
    appointmentGeneration: '2',
  };
  const allows = (operation, scope, now, pin = actor) => {
    try {
      requireAppointment(db, pin, scope, operation, t0 + now, 'MANDATE_REQUIRED');
      return true;
    } catch (error) {
      assert.deepEqual([error.status, error.code], [403, 'MANDATE_REQUIRED']);
      return false;
    }
  };
  assert.deepEqual(
    [-1, 0, 5 * hour - 1, 5 * hour].map((now) => allows('IssueDecision', meet, now)),
    [false, true, true, false],
  );
  assert.deepEqual(
    [hour - 1, hour, 3 * hour - 1, 3 * hour].map((now) => allows('RecordTechnicalMeeting', event, now)),
    [false, true, true, false],
  );
  assert.equal(allows('RecordTechnicalMeeting', meet, 2 * hour), false);
  assert.equal(allows('RecordTechnicalMeeting', otherEvent, 2 * hour), false);
  assert.equal(allows('IssueDecision', meet, hour, { ...actor, appointmentGeneration: '1' }), false);
  assert.equal(allows('IssueDecision', meet, hour, { ...actor, personId: randomUUID() }), false);
  assert.equal(allows('IssueDecision', { ...meet, meetId: randomUUID() }, hour), false);
  const mandate = requireAppointment(db, actor, event, 'IssueDecision', t0 + 2 * hour, 'MANDATE_REQUIRED');
  assert.deepEqual(mandate.eligibleFunctions, ['IssueDecision', 'RecordTechnicalMeeting']);
});

test('a delegated function is effective at the exact recorded reopening instant', (t) => {
  const base = at(hour).slice(0, -1);
  const { db, workspaceId, meetId, event, deputy } = registry(t, base + '4Z');
  const actor = {
    workspaceId,
    meetId,
    appointmentId: deputy.appointmentId,
    personId: deputy.personId,
    appointmentGeneration: deputy.generation,
  };
  const check = (time) => requireAppointment(db, actor, event, 'RecordTechnicalMeeting', time, 'MANDATE_REQUIRED');
  assert.throws(() => check(base + '399Z'), { status: 403, code: 'MANDATE_REQUIRED' });
  assert.equal(check(base + '400Z').appointmentId, deputy.appointmentId);
});

test("a procedure official's appointments carry the same delegated functions and term, except at a recorded generation", (t) => {
  const { db, workspaceId, meet, event, otherEvent, deputy, chief } = registry(t);
  let now = t0;
  // The mandate readers use the ledger, the clock and the call's appointment list of the procedure store.
  const store = /** @type {import('../src/records/procedures/deliberation.mjs').DeliberationStore} */ ({
    db,
    clock: () => now,
    appointments: null,
  });
  const functions = (scope, generation = null) =>
    officialAppointments(store, workspaceId, scope, deputy.appointmentId, generation)[0].eligibleFunctions;
  const during = (ms, read) => {
    now = t0 + ms;
    return read();
  };
  assert.deepEqual(
    [hour - 1, hour, 3 * hour - 1, 3 * hour].map((ms) => during(ms, () => functions(event))),
    [
      ['IssueDecision'],
      ['IssueDecision', 'RecordTechnicalMeeting'],
      ['IssueDecision', 'RecordTechnicalMeeting'],
      ['IssueDecision'],
    ],
  );
  assert.deepEqual(
    during(2 * hour, () => functions(meet)),
    ['IssueDecision'],
  );
  assert.deepEqual(
    during(2 * hour, () => functions(otherEvent)),
    ['IssueDecision'],
  );
  // A recorded generation is read as recorded, without delegations.
  assert.deepEqual(
    during(2 * hour, () => functions(event, 2n)),
    ['IssueDecision'],
  );
  assert.equal(
    during(2 * hour, () => officialAppointments(store, workspaceId, event, deputy.appointmentId, 1n)[0].generation),
    '1',
  );
  // The meet-wide list holds each appointment's current generation.
  assert.deepEqual(
    during(2 * hour, () =>
      officialAppointments(store, workspaceId, event).map((a) => [a.personId, a.generation]),
    ).sort(),
    [
      [deputy.personId, '2'],
      [chief.personId, '1'],
    ].sort(),
  );
  const record = during(0, () => officialAppointments(store, workspaceId, meet, deputy.appointmentId)[0]);
  assert.deepEqual(
    [-1, 0, 5 * hour - 1, 5 * hour].map((ms) => Boolean(during(ms, () => activeAppointment(store, record, meet)))),
    [false, true, true, false],
  );
  assert.equal(
    during(0, () => Boolean(activeAppointment(store, record, { ...meet, meetId: randomUUID() }))),
    false,
  );
  const policy = { authorityRoles: ['JURY'], requiredConsultationRoles: [] };
  assert.deepEqual(
    [hour - 1, 2 * hour, 3 * hour].map((ms) =>
      during(ms, () => mandated(store, workspaceId, deputy.personId, event, policy, 'RecordTechnicalMeeting')),
    ),
    [false, true, false],
  );
  assert.equal(
    during(5 * hour, () => mandated(store, workspaceId, deputy.personId, meet, policy, 'IssueDecision')),
    false,
  );
});
