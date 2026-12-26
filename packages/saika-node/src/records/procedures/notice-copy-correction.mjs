// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError } from '../../wire.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';
import { wireDocumentBytes } from '../evidence/blob-store.mjs';

export function verifyCorrectedCopy(notice, decision, previous, readBlob) {
  const { service } = notice;
  const { originalNoticeId, changedFields, reason } = service.copyCorrection;
  const original = previous.find((entry) => entry.noticeId === originalNoticeId);
  if (
    !reason.trim() ||
    !original ||
    original.decisionId !== decision.decisionId ||
    !['DISPATCHED', 'RECEIVED'].includes(original.service.event) ||
    original.purpose !== 'DECISION_SERVICE' ||
    notice.purpose !== original.purpose ||
    service.event !== 'DISPATCHED' ||
    service.sourceNoticeId !== null ||
    !isDeepStrictEqual([...original.recipientRefs].sort(), [...notice.recipientRefs].sort()) ||
    (original.fact.occurredAt &&
      notice.fact.occurredAt &&
      utcInstantKey(original.fact.occurredAt) > utcInstantKey(notice.fact.occurredAt))
  )
    throw new ApiError(409, 'CORRECTION_NOTICE_MISMATCH');
  if (notice.servedContentDigest !== digest(decision))
    throw new ApiError(
      409,
      'SUBSTANTIVE_REVIEW_REQUIRED',
      'The corrected copy must reproduce the issued decision. Refer a proposed change to the designated review authority.',
    );
  const bytes = wireDocumentBytes(readBlob(original.servedContentDigest));
  if (!bytes) throw new ApiError(409, 'CORRECTED_COPY_UNREADABLE');
  /** @type {any} The copy is compared with the issued decision below. */
  let copy;
  try {
    copy = parseWireJson(bytes);
  } catch {
    throw new ApiError(409, 'CORRECTED_COPY_UNREADABLE');
  }
  const fields = ['findings', 'reasoning'].filter((field) => copy?.proposal?.[field] !== decision.proposal[field]);
  if (!isDeepStrictEqual(fields, [...changedFields].sort()) || !fields.length)
    throw new ApiError(409, 'CORRECTED_COPY_MISMATCH');
  for (const field of fields) {
    if (typeof copy?.proposal?.[field] !== 'string') throw new ApiError(409, 'CORRECTED_COPY_MISMATCH');
    copy.proposal[field] = decision.proposal[field];
  }
  if (!isDeepStrictEqual(copy, decision)) throw new ApiError(409, 'CORRECTED_COPY_MISMATCH');
}
