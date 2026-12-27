// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { containsScope, isAdoptedRuleRef, utcInstantKey } from '../../procedure-validation.mjs';
import { ApiError, validateRecord } from '../../wire.mjs';

import { currentAuthorityRecord } from './authority-records.mjs';

export function checkDomesticAthleteReview(db, blobs, workspace, principal, appointment, approval, now) {
  const { manifestId, manifestRevision, ruleRef, entrySnapshotDigest } = approval.domesticAthleteReview;
  const { scope } = appointment;
  const manifest = currentAuthorityRecord(db, workspace, principal.meetId, 'rules', manifestId);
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
  /** @type {any} The snapshot is validated and checked against the appointment below. */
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
    utcInstantKey(snapshot.asOf) > utcInstantKey(new Date(now).toISOString())
  )
    throw new ApiError(403, 'ENTRY_SNAPSHOT_MISMATCH');
  if (scope.coverage === 'MEET' || scope.eventIds.some((id) => snapshot.enteredEventIds.includes(id)))
    throw new ApiError(403, 'ATHLETE_DUTY_EVENTS_OVERLAP');
}
