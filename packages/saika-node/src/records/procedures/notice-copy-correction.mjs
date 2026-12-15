// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError } from '../../wire.mjs';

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
    Date.parse(original.fact.occurredAt) > Date.parse(notice.fact.occurredAt)
  )
    throw new ApiError(409, 'CORRECTION_NOTICE_MISMATCH');
  if (notice.servedContentDigest !== digest(decision))
    throw new ApiError(
      409,
      'SUBSTANTIVE_REVIEW_REQUIRED',
      'The corrected copy must reproduce the issued decision. Refer a proposed change to the designated review authority.',
    );
  const source = readBlob(original.servedContentDigest);
  if (source.size > 256 * 1024) throw new ApiError(409, 'CORRECTED_COPY_UNREADABLE');
  const bytes = Buffer.concat([...source.chunks]);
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
