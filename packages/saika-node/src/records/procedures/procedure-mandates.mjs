// SPDX-License-Identifier: Apache-2.0
// @ts-check
// An official's appointments in a case's scope and the mandate they give for a procedure function.
//
// A procedure official's grant names only the person (officialGrantTerms). A function is allowed by any of the
// person's current appointments in the case scope that the routed policy's roles admit, where requireAppointment
// (authority-registry.mjs) checks the one appointment and generation a grant pins against its eligible functions.
// Both read an appointment's current generation with the functions delegated to it (effectiveAppointment) and
// the same term (appointmentInTerm).
import { appointmentInTerm, effectiveAppointment } from '../authority/delegations.mjs';

import { readingFunctions } from './procedure-functions.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

const caseReaders = readingFunctions('case');
const recordReaders = readingFunctions('records');

/**
 * The appointments in a meet as they apply to `scope` now (current generations, with delegations), or one
 * appointment (`id`), optionally at a recorded `generation`, which is read as recorded, without delegations.
 * Within one call of the procedure store the meet's list is read once (`store.appointments`, see
 * deliberation.mjs).
 * @param {DeliberationStore} store
 */
export function officialAppointments(store, w, scope, id, generation = null) {
  if (id == null && generation === null && store.appointments) {
    const key = w + '\n' + JSON.stringify(scope);
    if (!store.appointments.has(key)) store.appointments.set(key, readAppointments(store, w, scope));
    return [...store.appointments.get(key)];
  }
  return readAppointments(store, w, scope, id, generation);
}

/** @param {DeliberationStore} store */
function readAppointments(store, w, scope, id = null, generation = null) {
  const rows = store.db
    .prepare(
      `SELECT record, EXISTS(SELECT 1 FROM authority_registry d WHERE d.workspace=a.workspace AND d.meet=a.meet
      AND d.kind='delegations' AND json_extract(d.record,'$.delegateAppointmentId')=a.id) AS delegated
      FROM authority_registry a WHERE workspace=? AND meet=? AND kind='appointments'
    AND (? IS NULL OR id=?) AND version=COALESCE(?, (SELECT MAX(version) FROM authority_registry b WHERE b.workspace=a.workspace AND b.kind=a.kind AND b.id=a.id))`,
    )
    .all(w, scope.meetId, id ?? null, id ?? null, generation);
  return rows.map(({ record, delegated }) => {
    const a = JSON.parse(/** @type {string} */ (record));
    return delegated && generation === null ? effectiveAppointment(store.db, w, a, scope, store.clock()) : a;
  });
}

/** @param {DeliberationStore} store */
export function activeAppointment(store, record, scope) {
  return record && appointmentInTerm(record, scope, store.clock());
}

/** @param {DeliberationStore} store */
export function mandated(store, w, person, scope, policy, operation) {
  const valid = officialAppointments(store, w, scope).filter(
    (a) => a.personId === person && activeAppointment(store, a, scope),
  );
  const caseRead = operation === 'ReadCase';
  return valid.some((a) => {
    if (
      (caseRead || !operation || operation === 'RecordConsultation') &&
      policy.requiredConsultationRoles.includes(a.role) &&
      a.eligibleFunctions.includes('RecordConsultation')
    )
      return true;
    if (!policy.authorityRoles.includes(a.role) || operation === 'RecordConsultation') return false;
    if (caseRead && a.eligibleFunctions.some((f) => caseReaders.includes(f))) return true;
    return operation && !caseRead
      ? a.eligibleFunctions.includes(operation)
      : a.eligibleFunctions.some((f) => recordReaders.includes(f));
  });
}

/** @param {DeliberationStore} store */
export function individualMandates(store, w, actor, { current, policy }) {
  if (
    policy.minimumDistinctMembers !== 1 ||
    policy.quorumRequired !== 1 ||
    policy.approvalMethod === 'DOCUMENTED_EXTERNAL'
  )
    return [];
  return officialAppointments(store, w, current.scope).filter(
    (app) =>
      app.personId === actor.personId &&
      activeAppointment(store, app, current.scope) &&
      app.eligibleFunctions.includes('IssueDecision') &&
      policy.authorityRoles.includes(app.role) &&
      policy.requiredSeats.every((seat) => seat.count === 1 && seat.role === app.role),
  );
}
