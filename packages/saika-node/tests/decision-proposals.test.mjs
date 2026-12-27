// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID as id } from 'node:crypto';
import test from 'node:test';

import { sample, setup } from './support/deliberation.mjs';

test('manual drafts check the effect owner, decision basis and evidence in that order before filing', (t) => {
  const f = setup(t, { permittedEffectKinds: ['MANUAL_OUTCOME_ONLY'] });
  f.route();
  const cut = f.freeze();
  function draft({ foreign = false, basis = false, description = '　 ' }) {
    return f.proposal(cut, (p) => {
      if (foreign) p.affectedTargets[0].ownerEpoch = id();
      if (!basis) p.reasoning = '　 ';
      p.effects[0].kind = 'MANUAL_OUTCOME_ONLY';
      p.effects[0].payload = { description, automaticApplication: false, evidenceRefs: [f.evidence] };
    });
  }
  assert.throws(() => draft({ foreign: true }), { code: 'EFFECT_UNAVAILABLE' });
  assert.throws(() => draft({}), { code: 'DECISION_BASIS_REQUIRED' });
  assert.throws(() => draft({ basis: true }), { code: 'MANUAL_OUTCOME_EVIDENCE_REQUIRED', status: 422 });
  assert.deepEqual(f.store.list(f.workspace, f.officials[0], 'decision-proposals', null, 10), []);
  const proposal = draft({ basis: true, description: 'File the countersigned minutes' });
  assert.equal(proposal.effects[0].payload.description, 'File the countersigned minutes');
});

test('time relief needs papers for the named attempt and counts an interval once across effects', (t) => {
  const attemptId = id();
  const intervalId = id();
  const scope = {
    ...sample('RecordCaseReceipt').scope,
    coverage: 'TARGETS',
    eventIds: [id()],
    attemptIds: [attemptId],
  };
  function original(text, mediaType = 'text/plain') {
    const bytes = Buffer.from(text);
    const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    return { bytes, mediaType, digest };
  }
  const interval = original('Clock stopped between 1 and 2 seconds');
  const basis = original('The Jury verified the interrupted second');
  const accounting = original(
    JSON.stringify({
      attemptId,
      intervalId,
      intervalDigest: interval.digest,
      basisDigest: basis.digest,
      kind: 'ELAPSED_CREDIT',
      fromMs: '1000',
      untilMs: '2000',
    }),
    'application/vnd.saika.filed-interval-accounting+json',
  );
  const documents = [interval, basis, accounting];
  const evidenceRefs = documents.map(({ digest }) => ({ kind: 'DOCUMENT', digest }));
  const f = setup(t, { permittedEffectKinds: ['AUTHORIZE_TIME_RELIEF'] }, { receipt: { scope, evidenceRefs } });
  for (const { bytes, mediaType, digest } of documents) {
    const doc = { uploadId: id(), expectedSize: String(bytes.length), expectedDigest: digest, mediaType, scope };
    f.blobs.begin(f.workspace, f.clerk.principalId, doc, new Date(Date.now() + 60000).toISOString());
    f.blobs.put(f.workspace, f.clerk.principalId, doc.uploadId, 0, bytes.length, bytes);
    f.blobs.complete(f.workspace, f.clerk.principalId, doc);
  }
  f.route();
  // The authority covers the meet. Only the evidence cut and proposal cover this one attempt.
  const cut = f.get(
    f.apply('FreezeCaseRecord', {
      caseId: f.caseId,
      expectedCaseRevision: f.entries.getCase(f.workspace, f.clerk, f.caseId).caseRevision,
      scope,
      evidenceIds: [],
      partySubmissionIds: [],
    }),
  );
  function draft(...intervals) {
    return f.proposal(cut, (p) => {
      p.scope = scope;
      const [target] = p.affectedTargets;
      Object.assign(target, { targetKind: 'ATTEMPT', targetId: attemptId });
      p.effects = intervals.map((ref) => ({
        effectId: id(),
        target,
        kind: 'AUTHORIZE_TIME_RELIEF',
        payload: {
          attemptIds: [attemptId],
          intervalRefs: [ref],
          compensationMs: '1000',
          additionalAllowanceMs: '0',
          basisMode: 'COMPENSATE_ELAPSED',
        },
      }));
    });
  }
  assert.throws(() => draft(id()), { code: 'EFFECT_UNAVAILABLE' });
  assert.throws(() => draft(intervalId, intervalId), { code: 'INTERVAL_PAPER_REVIEW_REQUIRED' });
  assert.deepEqual(f.store.list(f.workspace, f.officials[0], 'decision-proposals', null, 10), []);
  const proposal = draft(intervalId);
  assert.equal(proposal.effects[0].target.targetId, attemptId);
});
