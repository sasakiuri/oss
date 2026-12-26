// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { verifyCorrectedCopy } from '../src/records/procedures/notice-copy-correction.mjs';

test('a correction restores the served copy to the issued text and preserves every other field', () => {
  const decision = {
    decisionId: 'issued',
    proposal: { findings: 'Received on 15 May', reasoning: 'Filed within time.', effects: ['refer'] },
  };
  const copy = structuredClone(decision);
  copy.proposal.findings = 'Received on 51 May';
  const corrected = {
    servedContentDigest: digest(decision),
    recipientRefs: ['reporter'],
    purpose: 'DECISION_SERVICE',
    fact: { occurredAt: '2026-12-01T00:01:00Z' },
    service: {
      event: 'DISPATCHED',
      sourceNoticeId: null,
      copyCorrection: {
        originalNoticeId: 'original',
        changedFields: ['findings'],
        reason: 'Transposed digits in served copy.',
      },
    },
  };
  const previous = [
    {
      noticeId: 'original',
      decisionId: 'issued',
      servedContentDigest: 'served-copy',
      purpose: 'DECISION_SERVICE',
      recipientRefs: ['reporter'],
      service: { event: 'RECEIVED' },
      fact: { occurredAt: '2026-12-01T00:00:00.0002Z' },
    },
  ];
  const check = (notice = corrected, old = copy) => {
    const data = Buffer.from(JSON.stringify(old));
    return verifyCorrectedCopy(notice, decision, previous, () => ({ size: data.length, chunks: [data] }));
  };
  check();
  assert.throws(() => check({ ...corrected, fact: { occurredAt: '2026-12-01T00:00:00.0001Z' } }), {
    code: 'CORRECTION_NOTICE_MISMATCH',
  });
  assert.throws(() => check({ ...corrected, servedContentDigest: digest(copy) }), {
    code: 'SUBSTANTIVE_REVIEW_REQUIRED',
  });
  assert.throws(() => check(corrected, { ...copy, proposal: { ...copy.proposal, effects: ['dismiss'] } }), {
    code: 'CORRECTED_COPY_MISMATCH',
  });
  assert.throws(() => check(corrected, decision), { code: 'CORRECTED_COPY_MISMATCH' });
  assert.throws(() => check({ ...corrected, recipientRefs: ['other'] }), { code: 'CORRECTION_NOTICE_MISMATCH' });
});
