// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { containsScope, isAdoptedRuleRef, utcInstantKey } from '../../procedure-validation.mjs';
import { ApiError, validateRecord } from '../../wire.mjs';

import { currentAuthorityRecord } from './authority-records.mjs';

/** The entire closed UTC interval must precede expiry and any subsequent appointment change. */
export function historicalMandate(db, workspace, scope, pin, from, through) {
  const rows = db
    .prepare(
      "SELECT record,operation,CAST(version AS TEXT) AS generation FROM authority_registry WHERE workspace=? AND meet=? AND kind='appointments' AND id=? AND version>=? ORDER BY version LIMIT 2",
    )
    .all(workspace, scope.meetId, pin.appointmentId, BigInt(pin.generation));
  const first = rows[0];
  if (first?.generation !== pin.generation || first.operation !== 'RegisterOfficialAppointment')
    throw new ApiError(409, 'HISTORICAL_AUTHORITY_UNCONFIRMED');
  const a = JSON.parse(first.record);
  let end = utcInstantKey(a.validUntil);
  if (rows[1]) {
    const next = JSON.parse(rows[1].record);
    const changed = utcInstantKey(next.endedAt ?? next.validFrom);
    if (changed < end) end = changed;
  }
  if (
    !containsScope(a.scope, scope) ||
    utcInstantKey(a.validFrom) > utcInstantKey(from) ||
    utcInstantKey(through) >= end
  )
    throw new ApiError(409, 'HISTORICAL_AUTHORITY_UNCONFIRMED');
  return a;
}

function adopted(manifest, record) {
  return (
    manifest?.activation === 'VERIFIED_FOR_EVENT' &&
    containsScope(manifest.scope, record.terms.scope) &&
    record.ruleRefs.every((ref) => isAdoptedRuleRef(manifest, ref))
  );
}

function coversTerm(appointment, generation, record) {
  return (
    appointment?.generation === generation &&
    containsScope(appointment.scope, record.terms.scope) &&
    utcInstantKey(appointment.validFrom) <= utcInstantKey(record.terms.validFrom) &&
    utcInstantKey(record.validUntil) <= utcInstantKey(appointment.validUntil) &&
    (!appointment.endedAt || utcInstantKey(record.validUntil) <= utcInstantKey(appointment.endedAt))
  );
}

// Each link points to the particular instrument used by its issuer. An independent appointment
// or another delegation to the same person cannot silently replace that instrument.
function chainProblem(db, workspace, meet, first, atKey) {
  const seen = new Set();
  let record = first;
  for (;;) {
    const { terms } = record;
    const parent = currentAuthorityRecord(db, workspace, meet, 'appointments', record.parentAppointmentId);
    const delegate = currentAuthorityRecord(db, workspace, meet, 'appointments', record.delegateAppointmentId);
    if (
      !coversTerm(parent, terms.parentGeneration, record) ||
      !coversTerm(delegate, terms.delegateGeneration, record) ||
      parent.personId !== terms.delegatingPersonId ||
      [parent, delegate].some((a) => a.endedAt && utcInstantKey(a.endedAt) <= atKey)
    )
      return 'DELEGATION_APPOINTMENT_REQUIRED';
    if (record === first) seen.add(delegate.personId);
    if (seen.has(parent.personId)) return 'DELEGATION_CYCLE';
    seen.add(parent.personId);
    if (atKey < utcInstantKey(terms.validFrom) || atKey >= utcInstantKey(record.validUntil))
      return 'DELEGATION_OUTSIDE_TERM';
    const manifest = currentAuthorityRecord(db, workspace, meet, 'rules', terms.manifestId);
    if (!adopted(manifest, record)) return 'DELEGATION_RULE_NOT_ADOPTED';
    if (!terms.sourceDelegationId)
      return record.permittedFunctions.every((op) => parent.eligibleFunctions.includes(op))
        ? null
        : 'DIRECT_APPOINTMENT_REQUIRED';
    const source = currentAuthorityRecord(db, workspace, meet, 'delegations', terms.sourceDelegationId);
    if (
      !source?.terms.mayRedelegate ||
      source.delegateAppointmentId !== record.parentAppointmentId ||
      source.terms.delegateGeneration !== terms.parentGeneration ||
      !containsScope(source.terms.scope, terms.scope) ||
      utcInstantKey(source.terms.validFrom) > utcInstantKey(terms.validFrom) ||
      utcInstantKey(source.validUntil) < utcInstantKey(record.validUntil) ||
      !record.permittedFunctions.every((op) => source.permittedFunctions.includes(op))
    )
      return 'REDELEGATION_NOT_AUTHORIZED';
    record = source;
  }
}

export function delegationRecord(db, workspace, principal, command, approval, now) {
  const { delegationTerms: terms } = approval;
  const record = validateRecord('DelegationRecord', {
    terms,
    ...command.payload,
    evidenceRefs: command.payload.evidenceRefs.length ? command.payload.evidenceRefs : approval.evidenceRefs,
    authorityId: approval.authorityId,
    verifiedByPersonId: approval.verifiedByPersonId,
    recordedByPrincipalId: principal.principalId,
    recordedAt: new Date(now).toISOString(),
  });
  const start = utcInstantKey(terms.validFrom);
  if (terms.scope.meetId !== principal.meetId || start >= utcInstantKey(record.validUntil))
    throw new ApiError(422, 'INVALID_DELEGATION_INSTRUMENT');
  const manifest = currentAuthorityRecord(db, workspace, principal.meetId, 'rules', terms.manifestId);
  if (manifest?.revision !== terms.manifestRevision) throw new ApiError(409, 'DELEGATION_MANIFEST_STALE');
  const current = utcInstantKey(record.recordedAt);
  const error = chainProblem(db, workspace, principal.meetId, record, current < start ? start : current);
  if (error)
    throw new ApiError(
      403,
      error,
      error === 'REDELEGATION_NOT_AUTHORIZED' || error === 'DIRECT_APPOINTMENT_REQUIRED'
        ? 'Verify the authority for onward delegation or obtain a formal appointment for these duties.'
        : error,
    );
  return record;
}

/** An archived reopening time can be more precise than the local millisecond clock. */
function appointmentTime(now) {
  return utcInstantKey(typeof now === 'string' ? now : new Date(now).toISOString());
}

/**
 * Whether an appointment is in its term at `now` (from validFrom, before validUntil and an ending) and covers
 * `scope`.
 * @param {{ validFrom: string, validUntil: string, endedAt?: string, scope: object }} appointment
 * @param {object} scope
 * @param {number | string} now Local clock milliseconds or a validated UTC timestamp.
 */
export function appointmentInTerm(appointment, scope, now) {
  const at = appointmentTime(now);
  return (
    utcInstantKey(appointment.validFrom) <= at &&
    at < utcInstantKey(appointment.validUntil) &&
    (!appointment.endedAt || at < utcInstantKey(appointment.endedAt)) &&
    containsScope(appointment.scope, scope)
  );
}

// The appointment's functions for `scope` at `now`: its own and those of the delegations to its generation whose
// chain holds then.
export function effectiveAppointment(db, workspace, appointment, scope, now) {
  const rows = db
    .prepare(
      `SELECT record FROM authority_registry WHERE workspace=? AND meet=? AND kind='delegations'
    AND json_extract(record,'$.delegateAppointmentId')=?`,
    )
    .all(workspace, scope.meetId, appointment.appointmentId);
  if (!rows.length) return appointment;
  const at = appointmentTime(now);
  const functions = new Set(appointment.eligibleFunctions);
  for (const { record } of rows) {
    const delegation = JSON.parse(record);
    if (
      delegation.terms.delegateGeneration === appointment.generation &&
      containsScope(delegation.terms.scope, scope) &&
      !chainProblem(db, workspace, scope.meetId, delegation, at)
    )
      for (const op of delegation.permittedFunctions) functions.add(op);
  }
  return { ...appointment, eligibleFunctions: [...functions] };
}
