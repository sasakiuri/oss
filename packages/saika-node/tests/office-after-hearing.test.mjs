// SPDX-License-Identifier: MIT
// Office scenarios that build on a referral hearing's decisions, handed-over case or later rule edition. Each test
// runs the hearing on its own node (support/referral-hearing.mjs `heardOffice`) and reads its records again on a
// restored copy of the ledger. They are kept apart from server.test.mjs so the two files run in parallel.
import assert from 'node:assert/strict';
import test from 'node:test';

import { verifyCaseCustody } from './support/case-custody.mjs';
import { holdCaseEvidence } from './support/evidence-holds.mjs';
import { verifyExternalRuling } from './support/external-ruling.mjs';
import { verifyFeeRegister } from './support/fee-register.mjs';
import { meetingWorld } from './support/meeting-world.mjs';
import { startTestNode } from './support/node-harness.mjs';
import { issueOfficeDecision, adoptAppealFee, officeCommands, officeDecisions } from './support/office-procedure.mjs';
import { verifyOfficialsReports } from './support/officials-reports.mjs';
import { registerSpecialist, reviseEdition } from './support/procedure-fixtures.mjs';
import { heardOffice } from './support/referral-hearing.mjs';
import { inspectRestored } from './support/restored-host.mjs';
import { verifyRetentionReview } from './support/retention-review.mjs';

test('independent review of a historical paper decision over mTLS, including application and service', async (t) => {
  const node = await startTestNode(t);
  const world = await meetingWorld(node);
  const originalEditionConfirmedAt = new Date().toISOString();
  const {
    refs,
    meetingContext: { manifest: originalManifest },
  } = world;
  const meetingContext = await adoptAppealFee(node, world);
  const { buildProposal, applyAndServe } = officeDecisions(node, meetingContext, officeCommands(node));
  const { dir, grant, call, send, saveGrants, command, approve } = node;
  const external = await verifyExternalRuling({
    dir,
    grant,
    call,
    send,
    saveGrants,
    command,
    approve,
    refs,
    meetingContext,
    originalEditionConfirmedAt,
    originalManifest,
    buildProposal,
    applyAndServe,
  });
  await inspectRestored(node, async (inspectAs) => {
    for (const [actor, url, expected] of [
      [external.reviewer, external.auditPath, external.audit],
      [external.reviewer, external.decisionPath, external.decision],
    ]) {
      inspectAs(actor);
      assert.deepEqual((await call('GET', url)).body, expected);
    }
  });
});

test('hands an unresolved office case to its appointed custodian using separate credentials', async (t) => {
  const { node, refs, handover } = await heardOffice(t);
  const { dir, call, saveGrants } = node;
  // The scenario restores grants.json in its own hook, which must run before the node's directory is removed.
  await t.test('for the case closed with an open appeal', (subtest) =>
    verifyCaseCustody(subtest, { dir, call, saveGrants, refs, handover }),
  );
});

test('appointed officials generate distinct post-meet reports from reviewed cuts', async (t) => {
  const { node, refs, filing, handover } = await heardOffice(t);
  const { call, command, send, grant, saveGrants } = node;
  const reports = await verifyOfficialsReports({
    filing,
    call,
    command,
    send,
    grant,
    saveGrants,
    refs,
    ...handover.meetingContext,
  });
  await inspectRestored(node, async (inspectAs) => {
    for (const { actor, id, raw } of [reports.technical, reports.jury, reports.incidentReport, reports.appeals]) {
      inspectAs(actor);
      assert.deepEqual((await call('GET', '/resources/officials-reports/' + id + '/document')).body, raw);
      if (id === reports.technical.id) {
        assert.deepEqual((await call('GET', reports.dispatchRef.href.slice('/api/v3'.length))).body, reports.proof);
        assert.deepEqual((await call('GET', reports.receiptRef.href.slice('/api/v3'.length))).body, reports.received);
      }
    }
  });
});

test('a private deletion request is referred with both case holds still active', async (t) => {
  const node = await startTestNode(t);
  const {
    refs,
    document: { uploadId },
    filing,
    meetingContext,
  } = await meetingWorld(node);
  const { call, command, send, grant, saveGrants } = node;
  const { register, registrar, routingPolicy, appointment } = meetingContext;
  saveGrants(registrar);
  const specialist = await registerSpecialist(register, routingPolicy, refs);
  const manifest = await reviseEdition(meetingContext, refs, {
    specialist,
    impact: 'Adopt the specialist referral policy for private requests.',
  });
  const held = await holdCaseEvidence(node, {
    caseId: filing.targetId,
    uploadId,
    refs,
    meetingContext: { ...meetingContext, manifest },
  });
  const retentionReview = await verifyRetentionReview({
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
  });
  await inspectRestored(node, async (inspectAs) => {
    inspectAs(held.custodian);
    assert.equal((await call('GET', retentionReview.listPath)).status, 404);
    inspectAs({ ...held.custodian, caseIds: [retentionReview.caseId] });
    assert.deepEqual(
      (await call('GET', retentionReview.listPath)).body.items.map((h) => h.id),
      retentionReview.holds,
    );
    inspectAs({ ...grant, permission: 'case-clerk' });
    assert.deepEqual((await call('GET', '/blobs/' + retentionReview.statementDigest)).body, retentionReview.bytes);
  });
});

test('an offline filing survives fee failures and each documented fee movement stays separate', async (t) => {
  const node = await startTestNode(t);
  const world = await meetingWorld(node);
  const { refs, filing } = world;
  const { decision: earlier } = await issueOfficeDecision(node, refs, world.meetingContext);
  const meetingContext = await adoptAppealFee(node, world);
  const { decision: later } = await issueOfficeDecision(node, refs, meetingContext);
  const { call, command, send, grant, saveGrants, approve } = node;
  const fees = await verifyFeeRegister({
    call,
    send,
    command,
    grant,
    saveGrants,
    approve,
    refs,
    filing: filing.payload,
    meetingContext,
    decisions: [earlier, later],
  });
  await inspectRestored(node, async (inspectAs) => {
    inspectAs(fees.cashier);
    assert.deepEqual((await call('GET', fees.registerPath)).body, fees.list);
    assert.deepEqual((await call('GET', fees.feePath)).body, fees.movement);
    assert.equal((await send(fees.liability)).status, 503);
  });
});
