// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { containsScope } from '../../procedure-validation.mjs';
import { validateRecord } from '../../wire.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';
import { wireDocumentBytes } from '../evidence/blob-store.mjs';
import { reviewFiledTimetable } from '../procedures/filed-timetable.mjs';

export function readAttemptTimetable(db, blobs, config, register) {
  const { caseId, documentDigest } = register.attemptTimetable;
  const { workspaceId, meetId } = config;
  const filed = filedReceipt(db, workspaceId, caseId, { meetId });
  const receipt = filed && JSON.parse(filed.record);
  if (
    receipt?.caseKind !== 'SCHEDULE_VARIATION' ||
    !containsScope(receipt.scope, register.scope) ||
    !receipt.evidenceRefs.some((ref) => ref.kind === 'DOCUMENT' && ref.digest === documentDigest)
  )
    throw new Error('The attempt timetable needs its original schedule filing and scope.');
  const bytes = wireDocumentBytes(
    blobs.content(workspaceId, filed.owner, documentDigest, receipt.scope, 'application/json'),
  );
  if (!bytes) throw new Error('The attempt timetable exceeds the wire document limit.');
  if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== documentDigest)
    throw new Error('The stored attempt timetable differs from the filed document.');
  /** @type {any} The timetable is reviewed below. */
  const timetable = parseWireJson(bytes);
  reviewFiledTimetable(timetable, receipt.scope);
  const attempts = new Map(),
    enrolled = new Set(register.venues.flatMap((venue) => venue.entryIds));
  const covered = new Set();
  for (const slot of timetable.slots) {
    if (!enrolled.has(slot.entryId)) continue;
    validateRecord('FiledEntryAttempt', slot);
    if (
      (register.scope.eventIds.length && !register.scope.eventIds.includes(slot.eventId)) ||
      (register.scope.attemptIds.length && !register.scope.attemptIds.includes(slot.attemptId)) ||
      (register.scope.roundIds.length && !register.scope.roundIds.includes(slot.roundId)) ||
      (register.scope.cellIds.length && !register.scope.cellIds.includes(slot.cellId))
    )
      throw new Error('The attempt is outside the result register scope.');
    covered.add(slot.entryId);
    attempts.set(slot.attemptId, { caseId, documentDigest, scheduleRevision: timetable.scheduleRevision, slot });
  }
  if (covered.size !== enrolled.size)
    throw new Error('The timetable must identify the attempts of each registered entry.');
  return { revision: timetable.scheduleRevision, attempts };
}
