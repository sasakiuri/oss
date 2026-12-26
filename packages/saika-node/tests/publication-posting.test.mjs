// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { postingDeadline } from '../src/records/results/publication-posting.mjs';
import { resolvePostingProcedure } from '../src/rule-manifest.mjs';

import { resultOffice } from './support/issued-meet.mjs';
import { example } from './support/procedure-fixtures.mjs';

test('certifying an issued bulletin requires its inclusive posting window to have elapsed', async (t) => {
  const meet = resultOffice(t, { posting: true });
  const { office, publisher, certifier, edition } = meet;
  meet.submitVenueEdition({});
  const bulletin = meet.prepareIssue(await meet.approveCandidate('PRELIMINARY_RESULTS')).issue();

  const { notice } = example('RecordOfficialPosting');
  const proof = office.upload(Buffer.from('Signed posting record'), publisher.principalId);
  const postedAt = new Date().toISOString();
  const policy = edition.bundle.noticePolicies.find((item) => item.purpose === 'OFFICIAL_POSTING');
  Object.assign(notice, {
    noticeId: randomUUID(),
    caseId: null,
    decisionId: null,
    publicationId: bulletin.publicationId,
    servedContentDigest: bulletin.artifact.digest,
    legalTriggerPolicyId: policy.deadlinePolicyId,
    fact: {
      ...notice.fact,
      occurredAt: postedAt,
      recordedAt: postedAt,
      evidenceRefs: [{ kind: 'NOTICE_PROOF', digest: proof }],
    },
  });
  office.submit(
    publisher,
    'RecordOfficialPosting',
    { notice, postingAuthorityAppointmentId: certifier.appointmentId },
    notice.noticeId,
  );
  const posted = office.read(publisher, 'notices', notice.noticeId);
  const end = Date.parse(posted.postingEntry.deadlineAt);
  assert.equal(end, Date.parse(postedAt) + 60000);

  const final = meet.prepareIssue(await meet.approveCandidate('FINAL_RESULTS'));
  t.mock.timers.enable({ apis: ['Date'], now: end - 1 });
  const open = { status: 409, code: 'POSTING_WINDOW_OPEN' };
  assert.deepEqual(final.refusal(), open);
  t.mock.timers.setTime(end);
  assert.deepEqual(final.refusal(), open);
  t.mock.timers.setTime(end + 1);
  assert.equal(final.issue().receipt.postingNoticeId, notice.noticeId);
});

test('the posting clock preserves fractional UTC seconds and leaves uncertain deadlines for review', () => {
  const fact = { occurredAt: '2024-02-29T23:59:59.000000123Z', uncertaintyMs: '0' };
  const deadline = { durationSeconds: '2', boundary: 'INCLUSIVE' };
  assert.equal(postingDeadline(fact, deadline), '2024-03-01T00:00:01.000000123Z');
  assert.equal(postingDeadline({ ...fact, uncertaintyMs: null }, deadline), null);
  assert.equal(postingDeadline({ ...fact, uncertaintyMs: '1' }, deadline), null);
  assert.equal(postingDeadline(fact, { ...deadline, boundary: 'OFFICIAL_REVIEW' }), null);
  assert.equal(postingDeadline(fact, { ...deadline, durationSeconds: '9223372036854775807' }), null);
});

test('a scope with multiple adopted posting clocks must resolve the applicable preliminary notice', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE authority_registry(workspace,meet,kind,id,version INTEGER,record)');
  const workspace = randomUUID(),
    meet = randomUUID(),
    rule = randomUUID();
  const scope = { meetId: meet, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  const ref = {
    documentId: randomUUID(),
    documentDigest: digest('regulations'),
    edition: '1',
    clause: '4',
    applicabilityId: randomUUID(),
    verification: 'EVENT_ADOPTED',
  };
  const preliminary = { purpose: 'PRELIMINARY_RESULTS', ruleRefs: [{ ...ref, clause: '3' }] };
  const clock = { policyId: randomUUID(), trigger: 'OFFICIAL_POSTING', ruleRefs: [ref] };
  const one = {
    policyId: randomUUID(),
    purpose: 'OFFICIAL_POSTING',
    ruleRefs: [ref],
    deadlinePolicyId: clock.policyId,
  };
  const other = { ...one, policyId: randomUUID() };
  const insert = db.prepare('INSERT INTO authority_registry VALUES(?,?,?,?,?,?)');
  let revision = 0;
  function enter(noticePolicies, policy) {
    revision++;
    const bundle = { bundleId: randomUUID(), publicationPolicies: [policy], noticePolicies, deadlinePolicies: [clock] };
    const bundleDigest = digest(bundle);
    insert.run(workspace, meet, 'procedure-bundles', bundle.bundleId, 1, JSON.stringify({ ...bundle, bundleDigest }));
    const manifest = {
      activation: 'VERIFIED_FOR_EVENT',
      revision: String(revision),
      scope,
      procedureBundleDigest: bundleDigest,
      documents: [ref],
    };
    insert.run(workspace, meet, 'rules', rule, revision, JSON.stringify(manifest));
    return [{ kind: 'RULE', id: rule, revision: String(revision), digest: digest(manifest) }];
  }
  const lookup = (notices, policy = preliminary) =>
    resolvePostingProcedure(db, workspace, scope, enter(notices, policy));
  assert.equal(lookup([]), null);
  assert.throws(
    () => lookup([one], { ...preliminary, postingNoticePolicyId: randomUUID() }),
    /POSTING_POLICY_UNRESOLVED/,
  );
  assert.equal(lookup([one]).notice.policyId, one.policyId);
  assert.throws(() => lookup([one, other]), /POSTING_POLICY_UNRESOLVED/);
  assert.equal(
    lookup([one, other], { ...preliminary, postingNoticePolicyId: other.policyId }).notice.policyId,
    other.policyId,
  );
});
