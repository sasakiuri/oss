// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { authorityPayloadDigest as digest } from '../../src/procedure-validation.mjs';

export async function verifyManualOutcome({
  call,
  command,
  send,
  acted,
  read,
  actOn,
  draft,
  saveGrants,
  grant,
  official,
  config,
  refs,
  individual,
  scope,
  filing,
  authority,
}) {
  const caseId = randomUUID();
  const assigned = { ...official, caseIds: [caseId] };
  const act = actOn(caseId);
  saveGrants({ ...grant, permission: 'case-clerk' });
  const file = await act('RecordCaseReceipt', {
    ...filing,
    caseId,
    caseKind: individual.decisionKind,
    scope,
    evidenceRefs: refs,
  });
  saveGrants(assigned);
  await act('RouteCase', {
    caseId,
    expectedCaseRevision: '1',
    policyId: individual.policyId,
    bodyId: null,
    admissibility: 'ADMISSIBLE',
    routeReason: 'Review the signed amendment to the minutes.',
  });
  const current = await read(file);
  const cut = await read(
    await act('FreezeCaseRecord', {
      caseId,
      scope,
      expectedCaseRevision: current.caseRevision,
      evidenceIds: [],
      partySubmissionIds: [],
    }),
  );
  const proposal = await draft(caseId, current, cut, individual, {
    description: 'File the signed amendment with the meeting minutes.',
    evidenceRefs: refs,
    automaticApplication: false,
  });
  const issued = await act('IssueDecision', {
    proposalId: proposal.proposalId,
    proposalDigest: proposal.proposalDigest,
    expectedCaseRevision: proposal.expectedCaseRevision,
    expectedDecisionHeadId: null,
    authority,
  });
  const decision = await read(issued),
    head = await read(file);
  const desk = async () => (await call('GET', '/resources/cases/' + caseId + '?deskActions=1')).body.deskActions;
  assert.equal((await desk()).decisionEffectStatus, 'MANUAL_RECONCILIATION_REQUIRED');
  assert.equal(decision.proposal.effects[0].payload.automaticApplication, false);
  const status = { kind: 'decision-status', id: issued.id };
  const bytes = Buffer.from('Signed reconciliation of the filed addendum for ' + issued.id);
  const proof = {
    uploadId: randomUUID(),
    expectedSize: String(bytes.length),
    expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
  };
  saveGrants({ ...grant, permission: 'evidence-submitter' });
  await acted(command('BeginBlobUpload', { ...proof, scope, mediaType: 'text/plain' }));
  assert.equal(
    (
      await call('PUT', '/blob-uploads/' + proof.uploadId + '/content', bytes, {
        'content-type': 'application/octet-stream',
        'content-range': 'bytes 0-' + (bytes.length - 1) + '/' + bytes.length,
      })
    ).status,
    200,
  );
  await acted(command('CompleteBlobUpload', proof));
  const owner = { nodeId: config.nodeId, epoch: config.ownerEpoch };
  saveGrants({ ...assigned, referralOwner: owner });
  const receipt = {
    decisionId: issued.id,
    decisionRevision: decision.decisionRevision,
    proposalDigest: proposal.proposalDigest,
    targetSetDigest: digest(proposal.affectedTargets),
    effectId: proposal.effects[0].effectId,
    targetId: caseId,
    ownerNodeId: owner.nodeId,
    ownerEpoch: owner.epoch,
    applicationRevision: '1',
    resultingRevision: head.caseRevision,
    status: 'APPLIED',
    evidenceRefs: [{ kind: 'SIGNED_MINUTES', digest: proof.expectedDigest }],
    manualReconciliation: {
      personId: assigned.personId,
      observedAt: new Date().toISOString(),
      statement: 'I checked the filed addendum against the signed original.',
    },
  };
  const record = () => ({ ...command('RecordDecisionApplication', { receipt }), targetId: caseId });
  assert.equal((await send(record())).body.code, 'TARGET_OWNER_MANDATE_REQUIRED');
  saveGrants({ ...assigned, manualOutcomeOwner: owner });
  const cmd = record(),
    saved = await acted(cmd);
  assert.equal((await send(cmd)).body.replayed, true);
  assert.deepEqual(await read(saved), receipt);
  assert.equal((await read(status)).effectStatus, 'MANUAL_RECONCILIATION_REQUIRED');
  saveGrants(assigned);
  await act('ConfirmDecisionApplication', {
    decisionId: issued.id,
    decisionRevision: decision.decisionRevision,
    targetSetDigest: receipt.targetSetDigest,
    receiptIds: [saved.id],
  });
  assert.equal((await desk()).decisionEffectStatus, 'APPLIED');
  assert.equal((await read(status)).noticeState, 'PENDING');
  assert.deepEqual(await read(file), head);
  assert.deepEqual(await read(issued), decision);
}
