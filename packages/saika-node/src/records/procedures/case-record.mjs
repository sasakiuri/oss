// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The case record a panel hears: the frozen evidence cut and the panel's constitution.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, requireValue } from '../../wire.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';
import { filedRemand } from '../cases/remand-orders.mjs';

import { distinct, hashRecord, sameIds, unresolvedConflict } from './procedure-case.mjs';
import { activeAppointment, officialAppointments } from './procedure-mandates.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

/**
 * FreezeCaseRecord.
 * @param {DeliberationStore} store
 * @param {import('./procedure-operations.mjs').CaseCommand<'FreezeCaseRecord'>} c
 */
export function freezeCaseRecord(store, c) {
  const { w, x, commandId, id, ctx, save } = c;
  const { current } = ctx;
  requireValue(
    x.expectedCaseRevision === current.caseRevision && isDeepStrictEqual(x.scope, current.scope),
    'CASE_REVISION_MISMATCH',
  );
  const entries = store.db
    .prepare('SELECT entry_id,operation,record_bytes FROM case_entries WHERE workspace=? AND case_id=?')
    .all(w, id);
  requireValue(
    sameIds(
      x.evidenceIds,
      entries.filter((e) => e.operation === 'RecordExternalDecisionEvidence').map((e) => e.entry_id),
    ) &&
      sameIds(
        x.partySubmissionIds,
        entries.filter((e) => e.operation === 'RecordPartySubmission').map((e) => e.entry_id),
      ),
    'EVIDENCE_LIST_INCOMPLETE',
  );
  const material = [
    current,
    ...entries.map((e) => JSON.parse(Buffer.from(/** @type {Uint8Array} */ (e.record_bytes)).toString())),
  ];
  verifyTranslationSources(store, w, ctx.owner, current, entries, material);
  for (const item of material) {
    const refs = [
      ...(item.evidenceRefs ?? []),
      ...[item.received, item.claimedDecisionTime, item.incidentTime, item.reportedTime].flatMap(
        (v) => v?.evidenceRefs ?? [],
      ),
    ];
    for (const ref of refs) store.blobs.content(w, ctx.owner, ref.digest, current.scope);
    if (item.documentDigest) store.blobs.content(w, ctx.owner, item.documentDigest, current.scope);
  }
  const cut = {
    cutId: commandId,
    caseId: id,
    caseRevision: current.caseRevision,
    caseDigest: current.caseDigest,
    evidenceIds: [...x.evidenceIds].sort(),
    partySubmissionIds: [...x.partySubmissionIds].sort(),
    consultationIds: store.db
      .prepare("SELECT id FROM procedure_records WHERE workspace=? AND case_id=? AND kind='consultations' ORDER BY id")
      .all(w, id)
      .map((r) => r.id),
  };
  return save('evidence-cuts', commandId, 1, { ...cut, cutDigest: digest(cut) });
}

/**
 * ConstitutePanel and ReplacePanelMember.
 * @param {DeliberationStore} store
 * @param {import('./procedure-operations.mjs').CaseCommand<'ConstitutePanel'|'ReplacePanelMember'>} c
 */
export function panelCommand(store, c) {
  const { w, actor, x, op, id, ctx, save, get } = c;
  const { current, policy } = ctx;
  let p;
  if (op === 'ConstitutePanel') p = x.snapshot;
  else {
    const existing = get('panels', x.panelId);
    requireValue(
      existing.panelRevision === x.expectedPanelRevision &&
        existing.memberAppointmentIds.includes(x.oldAppointmentId) &&
        !existing.memberAppointmentIds.includes(x.newAppointmentId),
      'PANEL_REVISION_STALE',
    );
    const oldPin = existing.appointmentGenerations.find((pin) => pin.appointmentId === x.oldAppointmentId);
    requireValue(oldPin, 'APPOINTMENT_GENERATION_STALE');
    const oldMember = officialAppointments(store, w, current.scope, x.oldAppointmentId, BigInt(oldPin.generation))[0];
    requireValue(oldMember, 'APPOINTMENT_MISSING');
    const oldPerson = oldMember.personId;
    const newMember = officialAppointments(store, w, current.scope, x.newAppointmentId)[0];
    requireValue(newMember, 'APPOINTMENT_MISSING');
    p = {
      ...existing,
      panelRevision: String(BigInt(existing.panelRevision) + 1n),
      memberAppointmentIds: existing.memberAppointmentIds.map((a) =>
        a === x.oldAppointmentId ? x.newAppointmentId : a,
      ),
      appointmentGenerations: existing.appointmentGenerations.map((v) =>
        v.appointmentId === x.oldAppointmentId
          ? { appointmentId: x.newAppointmentId, generation: newMember.generation }
          : v,
      ),
      presentPersonIds: existing.presentPersonIds.filter((a) => a !== oldPerson),
      recusedPersonIds: existing.recusedPersonIds.filter((a) => a !== oldPerson),
      conflictReviewedPersonIds: existing.conflictReviewedPersonIds.filter((person) => person !== oldPerson),
      chairPersonId: existing.chairPersonId === oldPerson ? null : existing.chairPersonId,
    };
    p.panelDigest = hashRecord(p, 'panelDigest');
  }
  requireValue(!ctx.route.bodyId || p.panelId === ctx.route.bodyId, 'ROUTED_BODY_MISMATCH');
  const evidence = op === 'ConstitutePanel' ? x.constitutionEvidence : x.evidenceRefs;
  requireValue(evidence.length, 'PANEL_EVIDENCE_REQUIRED');
  for (const ref of evidence) store.blobs.content(w, actor.principalId, ref.digest, current.scope);
  const cut = store.db
    .prepare(
      "SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='evidence-cuts' AND json_extract(record,'$.cutDigest')=?",
    )
    .get(w, id, p.evidenceCutDigest);
  // A replacement records a membership change against the prior panel. Confirming
  // attendance and resuming the hearing require a cut of the current case revision.
  requireValue(
    cut &&
      (op === 'ReplacePanelMember' ||
        JSON.parse(/** @type {string} */ (cut.record)).caseRevision === current.caseRevision) &&
      p.procedurePolicyId === policy.policyId &&
      p.policyRevision === policy.policyRevision &&
      p.panelDigest === hashRecord(p, 'panelDigest'),
    'PANEL_CUT_INVALID',
  );
  panelMembers(store, w, current.scope, policy, p, op === 'ConstitutePanel');
  return save('panels', p.panelId, p.panelRevision, p);
}

/** @param {DeliberationStore} store */
export function panelMembers(store, w, scope, policy, panel, requireAttendance = true) {
  const appointments = panel.memberAppointmentIds.map((id) => officialAppointments(store, w, scope, id)[0]);
  requireValue(
    sameIds(
      panel.appointmentGenerations.map((x) => x.appointmentId),
      panel.memberAppointmentIds,
    ) &&
      appointments.every(
        (a) =>
          activeAppointment(store, a, scope) &&
          a.generation ===
            panel.appointmentGenerations.find((pin) => pin.appointmentId === a.appointmentId)?.generation &&
          policy.authorityRoles.includes(a.role),
      ),
    'APPOINTMENT_GENERATION_STALE',
  );
  const people = appointments.map((a) => a.personId);
  const remand = filedRemand(store.db, w, panel.caseId);
  if (remand)
    requireValue(
      people.every((person) => !remand.excludedPeople.includes(person) || panel.recusedPersonIds.includes(person)),
      'REMAND_PANEL_CONFLICT',
    );
  requireValue(
    distinct(people) &&
      distinct(panel.presentPersonIds) &&
      distinct(panel.recusedPersonIds) &&
      [...panel.presentPersonIds, ...panel.recusedPersonIds].every((id) => people.includes(id)),
    'PANEL_COMPOSITION_INVALID',
  );
  const eligible = appointments.filter(
    (a) => !panel.recusedPersonIds.includes(a.personId) && a.eligibleFunctions.includes('RecordBallot'),
  );
  requireValue(
    (!requireAttendance ||
      eligible.every(
        (a) =>
          panel.conflictReviewedPersonIds.includes(a.personId) &&
          !unresolvedConflict(store, w, panel.caseId, a.personId),
      )) &&
      panel.conflictReviewedPersonIds.every((id) => people.includes(id)),
    'CONFLICT_REVIEW_REQUIRED',
  );
  const present = eligible.filter((a) => panel.presentPersonIds.includes(a.personId));
  requireValue(
    eligible.length >= policy.minimumDistinctMembers &&
      policy.requiredSeats.every((seat) => eligible.filter((a) => a.role === seat.role).length >= seat.count),
    'REQUIRED_SEAT_MISSING',
  );
  requireValue(!requireAttendance || present.length >= policy.quorumRequired, 'QUORUM_MISSING');
  requireValue(!panel.chairPersonId || present.some((a) => a.personId === panel.chairPersonId), 'CHAIR_INELIGIBLE');
  return { eligible, present };
}

/** @param {DeliberationStore} store */
export function verifyTranslationSources(store, w, owner, current, entries, material) {
  const originals = new Set(material.flatMap((item) => (item.translation ? [item.translation.originalDigest] : [])));
  if (!originals.size) return;
  const receipt = filedReceipt(store.db, w, current.caseId);
  originals.delete(receipt.receipt_digest);
  originals.delete(digest(JSON.parse(receipt.record)));
  for (const entry of entries)
    originals.delete('sha256:' + createHash('sha256').update(entry.record_bytes).digest('hex'));
  for (const original of originals) {
    try {
      store.blobs.content(w, owner, original, current.scope);
    } catch (error) {
      if (error.code === 'NOT_FOUND') throw new ApiError(409, 'TRANSLATION_ORIGINAL_UNAVAILABLE');
      throw error;
    }
  }
}
