// SPDX-License-Identifier: MIT
// @ts-check
// The two filed editions of an entry category correction, read when the correction is drafted and by the archive's
// eligibility review.
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { containsScope } from '../../procedure-validation.mjs';
import { ApiError, validateRecord } from '../../wire.mjs';
import { wireDocumentBytes } from '../evidence/blob-store.mjs';

import { citedAtFreeze } from './case-entries.mjs';
import { filedReceipt } from './case-receipts.mjs';

function mismatch() {
  return new ApiError(409, 'ENTRY_CATEGORY_SOURCE_MISMATCH');
}

// The receipt identifies the custodian of the two editions admitted as evidence.
export function readEntryCategoryCorrection(db, blobs, workspace, proposal, policy) {
  const [effect] = proposal.effects;
  const change = effect.payload.entryCategoryCorrection;
  const source = filedReceipt(db, workspace, proposal.caseId);
  const current = source && JSON.parse(source.record);
  if (
    !change ||
    current?.caseKind !== 'ELIGIBILITY' ||
    proposal.effects.length !== 1 ||
    effect.kind !== 'MANUAL_OUTCOME_ONLY' ||
    effect.target.targetKind !== 'PROCEDURE' ||
    effect.target.targetId !== current.caseId ||
    effect.payload.officeTimetableReview ||
    effect.payload.officeCopyDelivery ||
    effect.payload.officeRosterChange ||
    effect.payload.officePostponement ||
    !policy.entryCategoryRule ||
    !proposal.ruleRefs.some((r) => isDeepStrictEqual(r, policy.entryCategoryRule))
  )
    throw mismatch();
  const { eventId, entryId } = change;
  const eventScope = {
    meetId: proposal.scope.meetId,
    coverage: 'EVENTS',
    eventIds: [eventId],
    roundIds: [],
    cellIds: [],
    attemptIds: [],
  };
  if (!containsScope(current.scope, eventScope)) throw mismatch();
  const editions = [change.originalDigest, change.revisedDigest].map((hash) => {
    if (
      !effect.payload.evidenceRefs.some((r) => r.kind === 'DOCUMENT' && r.digest === hash) ||
      !citedAtFreeze(db, workspace, current, proposal, hash)
    )
      throw mismatch();
    const bytes = wireDocumentBytes(blobs.content(workspace, source.owner, hash, current.scope));
    if (!bytes) throw new ApiError(409, 'ENTRY_CATEGORY_DOCUMENT_REQUIRES_MANUAL_REVIEW');
    let edition;
    try {
      edition = validateRecord('FiledEntryCategory', parseWireJson(bytes));
    } catch {
      throw mismatch();
    }
    if (
      edition.eventId !== eventId ||
      edition.entryId !== entryId ||
      [edition.ageGroup, edition.affiliation].some((v) => v !== null && !v.trim())
    )
      throw mismatch();
    return edition;
  });
  const [original, revised] = editions;
  const changedFields = ['category', 'ageGroup', 'affiliation'].filter((key) => original[key] !== revised[key]);
  if (BigInt(revised.revision) <= BigInt(original.revision) || !changedFields.length) throw mismatch();
  return { ...change, original, revised, changedFields };
}
