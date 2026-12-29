// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID as id } from 'node:crypto';
import test from 'node:test';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';

import { setup, fixtureTime, sample } from './support/deliberation.mjs';

function notifiedCase(t, options = {}) {
  const representative = id(),
    deadlineId = id();
  const f = setup(
    t,
    {},
    {
      receipt: {
        representation: { representativeRef: representative, relationship: 'Documented party representative' },
      },
      policy: { recipientSources: ['REPORTER', 'REPRESENTATIVE'], deadlinePolicyId: deadlineId, ...options.policy },
      deadlines: [{ policyId: deadlineId, trigger: 'PERSONAL_NOTICE' }],
    },
  );
  const v = f.open(),
    votes = [v.vote(f.officials[0], 'YES'), v.vote(f.officials[1], 'YES')];
  const decision = v.issue(v.close(2), votes);
  const recorder = { ...f.officials[0], principalId: id(), personId: id() };
  const appointment = {
    ...f.appointments[0],
    appointmentId: id(),
    personId: recorder.personId,
    role: 'CLERK',
    eligibleFunctions: ['RecordDecisionNotice'],
  };
  f.register(appointment);
  function upload(content, kind) {
    const bytes = Buffer.from(content);
    const expectedDigest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const doc = {
      uploadId: id(),
      expectedDigest,
      expectedSize: String(bytes.length),
      mediaType: 'text/plain',
      scope: f.scope,
    };
    f.blobs.begin(f.workspace, recorder.principalId, doc, new Date(Date.now() + 86400000).toISOString());
    f.blobs.put(f.workspace, recorder.principalId, doc.uploadId, 0, bytes.length, bytes);
    f.blobs.complete(f.workspace, recorder.principalId, doc);
    return { kind, digest: expectedDigest };
  }
  const proof = upload('Synthetic signed notice and receipt record', 'NOTICE_PROOF');
  const reporter = f.receipt.reportedByRef;
  const record = (notice, actor = recorder) => f.get(f.apply('RecordDecisionNotice', { notice }, actor), actor);
  const status = () => f.store.get(f.workspace, recorder, 'decision-status', decision.decisionId);
  const event = (event, recipients, sourceNoticeId = null) => ({
    noticeId: id(),
    caseId: f.caseId,
    decisionId: decision.decisionId,
    publicationId: null,
    publicationPurpose: null,
    recipientRefs: recipients,
    channel: 'PERSONAL_DELIVERY',
    purpose: 'DECISION_SERVICE',
    legalTriggerPolicyId: null,
    servedContentDigest: digest(decision),
    fact: {
      occurredAt: new Date(fixtureTime).toISOString(),
      recordedAt: new Date(fixtureTime).toISOString(),
      uncertaintyMs: null,
      basis: 'DOCUMENT',
      evidenceRefs: [proof],
    },
    service: {
      event,
      decisionRevision: decision.decisionRevision,
      decisionDigest: digest(decision),
      recordingAppointmentId: appointment.appointmentId,
      appointmentGeneration: '0',
      sourceNoticeId,
      receivedByRef: event === 'RECEIVED' ? recipients[0] : null,
      copyVerificationRefs: [],
    },
  });
  return {
    f,
    decision,
    recorder,
    appointment,
    proof,
    reporter,
    representative,
    deadlineId,
    record,
    status,
    event,
    upload,
  };
}

test('notice ordering preserves submillisecond precision at the recording time', (t) => {
  const n = notifiedCase(t);
  const later = n.event('DISPATCHED', [n.reporter]);
  later.fact.occurredAt = '2026-12-01T00:00:00.0001Z';
  assert.throws(() => n.record(later), { code: 'NOTICE_TIME_INVALID' });
});

test('notice ordering rejects a receipt preceding its dispatch within the same millisecond', (t) => {
  const n = notifiedCase(t);
  n.f.store.clock = () => fixtureTime + 1;
  const dispatch = n.event('DISPATCHED', [n.reporter]);
  dispatch.fact.recordedAt = new Date(fixtureTime + 1).toISOString();
  dispatch.fact.occurredAt = '2026-12-01T00:00:00.0009Z';
  const sent = n.record(dispatch);
  const receipt = n.event('RECEIVED', [n.reporter], sent.noticeId);
  receipt.fact.recordedAt = dispatch.fact.recordedAt;
  receipt.fact.occurredAt = '2026-12-01T00:00:00.0001Z';
  assert.throws(() => n.record(receipt), { code: 'NOTICE_DISPATCH_MISMATCH' });
  receipt.fact.occurredAt = '2026-12-01T00:00:00.00090Z';
  assert.equal(n.record(receipt).noticeId, receipt.noticeId);
});

test('retains dispatch, refusal and individual receipts and changes only notice status without running a deadline', (t) => {
  const n = notifiedCase(t),
    initial = n.status();
  const dispatch = n.event('DISPATCHED', [n.reporter, n.representative]);
  const sent = n.record(dispatch);
  assert.equal(sent.serviceEntry.recordedByPersonId, n.recorder.personId);
  assert.equal(sent.serviceEntry.deadlineReview, 'NO_TRIGGER_FROM_DISPATCH');
  assert.equal(sent.legalTriggerPolicyId, null);
  assert.equal(n.status().noticeState, 'PENDING');
  const resent = n.record({ ...dispatch, noticeId: id() });
  assert.equal(resent.noticeId, sent.noticeId);
  assert.deepEqual(n.status().noticeIds, [sent.noticeId]);
  n.record(n.event('REFUSED', [n.representative], sent.noticeId));
  assert.equal(n.status().noticeState, 'PENDING');
  const actual = n.record(n.event('RECEIVED', [n.reporter], sent.noticeId));
  assert.equal(actual.serviceEntry.applicableDeadlinePolicyId, n.deadlineId);
  assert.equal(actual.serviceEntry.deadlineReview, 'OFFICIAL_REVIEW_REQUIRED');
  assert.equal(actual.legalTriggerPolicyId, null);
  assert.deepEqual(n.status().pendingNoticeRecipientRefs, [n.representative]);
  assert.equal(n.status().noticeState, 'PARTIALLY_RECEIVED');
  n.record(n.event('RECEIVED', [n.representative], sent.noticeId));
  const final = n.status();
  assert.equal(final.noticeState, 'RECIPIENTS_CONFIRMED');
  assert.deepEqual(final.pendingNoticeRecipientRefs, []);
  assert.equal(final.effectStatus, initial.effectStatus);
  assert.equal(final.reviewStatus, initial.reviewStatus);
  assert.equal(final.noticeIds.length, 4);
  assert.equal(n.f.entries.getCase(n.f.workspace, n.f.clerk, n.f.caseId).caseRevision, '3');
  const outbox = JSON.parse(
    n.f.db
      .prepare("SELECT record FROM procedure_records WHERE kind='decision-outbox' ORDER BY version DESC LIMIT 1")
      .get().record,
  );
  assert.equal(outbox.noticeState, 'RECIPIENTS_CONFIRMED');
  assert.equal(outbox.applicationState, 'PENDING');
});
test('a dispatch cannot confirm service to a party it did not name', (t) => {
  const n = notifiedCase(t);
  const sent = n.record(n.event('DISPATCHED', [n.reporter]));
  const before = n.status();
  assert.throws(() => n.record(n.event('RECEIVED', [n.representative], sent.noticeId)), {
    code: 'NOTICE_DISPATCH_MISMATCH',
  });
  assert.deepEqual(n.status(), before);
  n.record(n.event('RECEIVED', [n.reporter], sent.noticeId));
  assert.deepEqual(n.status().pendingNoticeRecipientRefs, [n.representative]);
});

test('an invalid group dispatch preserves the previous receipt and the pending representative', (t) => {
  const n = notifiedCase(t);
  n.record(n.event('RECEIVED', [n.reporter]));
  const before = n.status();
  assert.deepEqual(before.pendingNoticeRecipientRefs, [n.representative]);
  assert.throws(() => n.record(n.event('DISPATCHED', [n.representative, id()])), {
    code: 'NOTICE_RECIPIENT_UNVERIFIED',
  });
  assert.deepEqual(n.status(), before);
  assert.throws(() => n.record(n.event('DISPATCHED', [n.reporter, n.reporter])), { code: 'INVALID_RECORD' });
  assert.deepEqual(n.status(), before);
  const sent = n.record(n.event('DISPATCHED', [n.representative, n.reporter]));
  assert.equal(n.status().noticeState, 'PARTIALLY_RECEIVED');
  n.record(n.event('RECEIVED', [n.representative], sent.noticeId));
  assert.equal(n.status().noticeState, 'RECIPIENTS_CONFIRMED');
});

test('replaying a receipt keeps the original reference and a conflicting ID leaves service unchanged', (t) => {
  const n = notifiedCase(t);
  const receipt = n.event('RECEIVED', [n.representative]);
  const stored = n.record(receipt);
  const status = n.status();
  assert.equal(n.record({ ...receipt, noticeId: id() }).noticeId, stored.noticeId);
  assert.throws(() => n.record({ ...n.event('REFUSED', [n.reporter]), noticeId: stored.noticeId }), {
    code: 'NOTICE_ID_CONFLICT',
  });
  assert.deepEqual(n.status(), status);
});

test('a policy with no enumerated recipient sources keeps a receipt for official review', (t) => {
  const n = notifiedCase(t, { policy: { recipientSources: undefined } });
  const receipt = n.record(n.event('RECEIVED', [n.reporter]));
  assert.deepEqual(n.status().noticeIds, [receipt.noticeId]);
  assert.equal(n.status().noticeState, 'RECIPIENT_REVIEW_REQUIRED');
});

test('a translation corrected after oral service reaches the assigned official without rewriting the notice or starting a deadline', (t) => {
  const n = notifiedCase(t, { policy: { allowedChannels: ['ORAL'] } });
  const { f } = n;
  const served = n.record({ ...n.event('RECEIVED', [n.reporter]), channel: 'ORAL' });
  const before = n.status();
  const desk = () => f.store.caseDesk(f.workspace, f.officials[0], f.caseId);
  const source = digest(n.decision);
  function translate(revision, text) {
    const payload = sample('RecordPartySubmission');
    Object.assign(payload, { caseId: f.caseId, expectedCaseRevision: desk().caseRevision, text });
    Object.assign(payload.translation, { originalDigest: source, translationRevision: revision });
    const cmd = { operation: 'RecordPartySubmission', commandId: id(), payload };
    return f.entries.append(f.workspace, f.clerk, cmd, Buffer.from(JSON.stringify(cmd))).id;
  }
  translate('1', 'The case was closed.');
  assert.equal(desk().deskActions.latestTranslationCorrectionId, undefined);
  const corrected = translate('2', 'The case was referred for review.');
  assert.equal(desk().deskActions.latestTranslationCorrectionId, corrected);
  assert.equal(desk().decisionHeadId, n.decision.decisionId);
  assert.deepEqual(n.status(), before);
  const retained = f.store.get(f.workspace, n.recorder, 'notices', served.noticeId);
  assert.deepEqual(retained, served);
  assert.equal(retained.legalTriggerPolicyId, null);
  assert.equal(retained.serviceEntry.deadlineReview, 'OFFICIAL_REVIEW_REQUIRED');
  assert.throws(() => f.store.caseDesk(f.workspace, { ...f.officials[0], caseIds: [] }, f.caseId), {
    code: 'NOT_FOUND',
  });
});
test('unverified recipients, transport acknowledgements, wrong editions, incorrect dispatch links and proxy receipt claims cannot certify service', (t) => {
  const n = notifiedCase(t);
  const receipt = n.event('RECEIVED', [n.reporter]);
  assert.throws(() => n.record({ ...receipt, recipientRefs: [id()] }), { code: 'NOTICE_RECIPIENT_UNVERIFIED' });
  assert.throws(() => n.record({ ...receipt, service: { ...receipt.service, receivedByRef: n.representative } }), {
    code: 'NOTICE_RECEIPT_MISMATCH',
  });
  assert.throws(() => n.record({ ...receipt, service: { ...receipt.service, decisionRevision: '30' } }), {
    code: 'NOTICE_VERSION_MISMATCH',
  });
  assert.throws(() => n.record({ ...receipt, fact: { ...receipt.fact, basis: 'DEVICE' } }), {
    code: 'NOTICE_EVIDENCE_REQUIRED',
  });
  assert.throws(() => n.record({ ...receipt, fact: { ...receipt.fact, evidenceRefs: [] } }), {
    code: 'NOTICE_EVIDENCE_REQUIRED',
  });
  assert.throws(() => n.record({ ...receipt, service: { ...receipt.service, sourceNoticeId: id() } }), {
    code: 'NOTICE_DISPATCH_MISMATCH',
  });
  assert.throws(() => n.record({ ...receipt, channel: 'OFFICIAL_BOARD' }), { code: 'NOTICE_POLICY_MISMATCH' });
  const copy = n.upload('Synthetic copy of the issued decision', 'DOCUMENT');
  assert.throws(() => n.record({ ...receipt, servedContentDigest: copy.digest }), { code: 'NOTICE_COPY_UNVERIFIED' });
  const verified = n.record({
    ...receipt,
    servedContentDigest: copy.digest,
    service: { ...receipt.service, copyVerificationRefs: [n.proof] },
  });
  assert.equal(verified.servedContentDigest, copy.digest);
  assert.equal(verified.service.decisionDigest, digest(n.decision));
});
test('records service after issuing appointments end using the issued policy and current clerk appointment, and enforces case grants at read time', (t) => {
  const n = notifiedCase(t, { policy: { recipientSources: undefined } });
  for (const app of n.f.appointments)
    n.f.register({ ...app, generation: '1', endedAt: new Date(fixtureTime).toISOString() });
  n.f.store.resolvePolicy = () => {
    throw new Error('The current adoption differs');
  };
  const saved = n.record(n.event('RECEIVED', [n.reporter]));
  assert.equal(n.status().noticeState, 'RECIPIENT_REVIEW_REQUIRED');
  assert.equal(
    n.f.store.get(n.f.workspace, n.recorder, 'decisions', n.decision.decisionId).decisionId,
    n.decision.decisionId,
  );
  assert.throws(() => n.f.store.get(n.f.workspace, { ...n.recorder, caseIds: [] }, 'notices', saved.noticeId), {
    status: 404,
  });
  n.f.register({ ...n.appointment, generation: '1', endedAt: new Date(fixtureTime).toISOString() });
  assert.throws(() => n.record(n.event('DISPATCHED', [n.reporter])), { code: 'NOTICE_MANDATE_REQUIRED' });
  assert.throws(() => n.f.store.get(n.f.workspace, n.recorder, 'notices', saved.noticeId), {
    code: 'MANDATE_REQUIRED',
  });
});
test('notice and pending work share the outer transaction', (t) => {
  const n = notifiedCase(t);
  const before = n.status();
  n.f.db.exec(
    "CREATE TRIGGER fail_notice_outbox BEFORE INSERT ON procedure_records WHEN new.kind='decision-outbox' BEGIN SELECT RAISE(ABORT,'test write failure'); END",
  );
  assert.throws(() => n.record(n.event('RECEIVED', [n.reporter])), /test write failure/);
  assert.deepEqual(n.status(), before);
  assert.deepEqual(n.f.store.list(n.f.workspace, n.recorder, 'notices', null, 10), []);
});
