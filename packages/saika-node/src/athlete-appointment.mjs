// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { containsScope, isAdoptedRuleRef } from './procedure-validation.mjs';
import { ApiError, validateRecord } from './wire.mjs';

export function checkDomesticAthleteReview(db, blobs, workspace, principal, appointment, approval, now) {
  const { manifestId, manifestRevision, ruleRef, entrySnapshotDigest } = approval.domesticAthleteReview;
  const { scope } = appointment;
  const row = db
    .prepare(
      "SELECT record FROM authority_registry WHERE workspace=? AND meet=? AND kind='rules' AND id=? ORDER BY version DESC LIMIT 1",
    )
    .get(workspace, principal.meetId, manifestId);
  const manifest = row && JSON.parse(row.record);
  if (
    manifest?.jurisdiction !== 'JRSF' ||
    manifest.activation !== 'VERIFIED_FOR_EVENT' ||
    manifest.revision !== manifestRevision ||
    !containsScope(manifest.scope, scope) ||
    !isAdoptedRuleRef(manifest, ruleRef) ||
    !appointment.basis.some((source) => isDeepStrictEqual(source, ruleRef))
  )
    throw new ApiError(409, 'ATHLETE_REVIEW_RULE_NOT_ADOPTED');
  if (
    !approval.compatibilityEvidenceRefs.some(
      (ref) => ref.kind === 'SOURCE_SNAPSHOT' && ref.digest === entrySnapshotDigest,
    )
  )
    throw new ApiError(403, 'ENTRY_SNAPSHOT_REQUIRED');

  // An event-only extract cannot establish all events entered by this person at the meet.
  const source = blobs.content(workspace, principal.principalId, entrySnapshotDigest, {
    meetId: principal.meetId,
    coverage: 'MEET',
    eventIds: [],
    roundIds: [],
    attemptIds: [],
    cellIds: [],
  });
  if (source.size > 256 * 1024) throw new ApiError(413, 'ENTRY_SNAPSHOT_TOO_LARGE');
  const bytes = Buffer.concat(Array.from(source.chunks));
  let snapshot;
  try {
    snapshot = parseWireJson(bytes);
  } catch {
    throw new ApiError(422, 'INVALID_ENTRY_SNAPSHOT');
  }
  validateRecord('AthleteEntrySnapshot', snapshot);
  if (
    snapshot.meetId !== principal.meetId ||
    snapshot.personId !== appointment.personId ||
    Date.parse(snapshot.asOf) > now
  )
    throw new ApiError(403, 'ENTRY_SNAPSHOT_MISMATCH');
  if (scope.coverage === 'MEET' || scope.eventIds.some((id) => snapshot.enteredEventIds.includes(id)))
    throw new ApiError(403, 'ATHLETE_DUTY_EVENTS_OVERLAP');
}
