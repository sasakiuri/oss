// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

export async function verifyRetentionReview({
  call,
  command,
  send,
  grant,
  saveGrants,
  held,
  specialist,
  appointment,
  uploadId,
  refs,
}) {
  const caseId = randomUUID();
  const { scope } = appointment;
  const clerk = { ...grant, permission: 'case-clerk' };
  const official = { ...grant, permission: 'procedure-official', personId: appointment.personId, caseIds: [caseId] };
  const custodian = { ...held.custodian, caseIds: [caseId, ...held.custodian.caseIds] };
  const example = (op) => structuredClone(fixtures.find((item) => item.operation === op).value.payload);
  const submit = async (operation, payload, targetId = caseId) => {
    const result = await send({ ...command(operation, payload), targetId });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.resultRef;
  };
  const recordPath = '/resources/cases/' + caseId;
  const listPath = '/resources/evidence-holds?caseId=' + caseId;
  saveGrants(clerk);
  await submit('RecordCaseReceipt', {
    ...example('RecordCaseReceipt'),
    caseId,
    scope,
    caseKind: 'SAFEGUARDING_REFERRAL',
    facts: 'A private statement was filed with the review desk.',
    evidenceRefs: refs,
  });
  saveGrants(custodian);
  assert.deepEqual((await call('GET', listPath)).body.items, []);
  const holds = [];
  for (const reason of [
    'Retain the original during confidential review.',
    'Preserve a copy for the pending referral.',
  ]) {
    const id = randomUUID();
    holds.push(await submit('HoldEvidence', { holdId: id, caseId, evidenceIds: [uploadId], reason }, id));
  }
  const first = (await call('GET', listPath + '&limit=1')).body;
  assert.equal(first.items.length, 1);
  const second = (await call('GET', listPath + '&limit=1&after=' + first.next)).body;
  assert.equal(second.next, null);
  assert.deepEqual([first.items[0].id, second.items[0].id], holds.map((h) => h.id).sort());
  assert.equal((await call('GET', listPath.replace(caseId, randomUUID()))).status, 404);
  saveGrants(clerk);
  const request =
    'Please remove the circulating copy. The restricted original is under review by the independent office.';
  const entry = await submit('RecordPartySubmission', {
    caseId,
    expectedCaseRevision: '1',
    partyId: randomUUID(),
    submissionKind: 'STATEMENT',
    text: request,
    evidenceRefs: refs,
    received: example('RecordCaseReceipt').receiptEvidence,
  });
  const entryPath = entry.href.slice('/api/v3'.length);
  const note = (await call('GET', entryPath)).body;
  const bytes = (await call('GET', '/blobs/' + note.recordDigest)).body;
  assert.equal(JSON.parse(bytes.toString()).text, request);
  const filed = (await call('GET', recordPath)).body;
  assert.equal(filed.admissibility, 'UNDECIDED');
  saveGrants(official);
  const route = await submit('RouteCase', {
    caseId,
    policyId: specialist.policyId,
    bodyId: null,
    expectedCaseRevision: filed.caseRevision,
    routeReason: 'The request concerns restricted evidence and needs the named independent authority.',
    admissibility: 'UNDECIDED',
  });
  const routed = (await call('GET', route.href.slice('/api/v3'.length))).body;
  const referral = {
    caseId,
    authorityName: specialist.referralAuthorities[0],
    expectedCaseRevision: routed.caseRevision,
    affectedScope: scope,
    reason: 'Review the distribution request. Both documented holds still apply to the private original.',
    evidenceRefs: refs,
  };
  assert.notEqual(
    (
      await send({
        ...command('ReferToExternalAuthority', { ...referral, authorityName: 'Unassigned destination' }),
        targetId: caseId,
      })
    ).status,
    200,
  );
  await submit('ReferToExternalAuthority', referral);
  const referred = (await call('GET', recordPath)).body;
  assert.equal(referred.lifecycle, 'REFERRED');
  assert.equal(referred.decisionHeadId, null);
  assert.equal(referred.admissibility, 'UNDECIDED');
  assert.equal(referred.referral.authorityName, referral.authorityName);
  assert.deepEqual(referred.referral.evidenceRefs, refs);
  assert.ok(!JSON.stringify(referred.referral).includes(request));
  assert.ok(!JSON.stringify(referred.referral).includes(note.recordDigest));
  saveGrants(custodian);
  assert.deepEqual(
    (await call('GET', listPath)).body.items.map((i) => i.id),
    holds.map((h) => h.id).sort(),
  );
  for (const h of holds) assert.equal((await call('GET', h.href.slice('/api/v3'.length))).body.state, 'ACTIVE');
  saveGrants({ ...custodian, caseIds: [held.custodian.caseIds[0]] });
  assert.equal((await call('GET', listPath)).status, 404);
  assert.equal((await call('GET', holds[0].href.slice('/api/v3'.length))).status, 404);
  saveGrants({ ...grant, permission: 'case-clerk', principalId: randomUUID() });
  assert.equal((await call('GET', recordPath)).status, 404);
  assert.equal((await call('GET', '/blobs/' + note.recordDigest)).status, 404);
  saveGrants(grant);
  assert.equal((await call('GET', '/resources/blob-uploads/' + uploadId)).body.state, 'VERIFIED');
  return { caseId, listPath, holds: holds.map((h) => h.id).sort(), statementDigest: note.recordDigest, bytes };
}
