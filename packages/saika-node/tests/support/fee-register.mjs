// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { authorityPayloadDigest as digest } from '../../src/procedure-validation.mjs';

export async function verifyFeeRegister({
  call,
  send,
  command,
  grant,
  saveGrants,
  approve,
  refs,
  filing,
  meetingContext,
  decisions,
}) {
  const { appointment, registrar, register, manifest, bundle } = meetingContext;
  const caseId = randomUUID();
  const source = { ...filing, caseId, caseKind: 'GENERAL_PROTEST', facts: 'Payment terminal unavailable at filing.' };
  const clerk = { ...grant, permission: 'case-clerk' };
  const submit = async (cmd) => {
    const reply = await send(cmd);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body;
  };
  const path = '/resources/cases/' + caseId;
  saveGrants(clerk);
  await submit({ ...command('RecordCaseReceipt', source), targetId: caseId });
  const original = (await call('GET', path)).body;
  assert.equal(original.admissibility, 'UNDECIDED');

  const fee = {
    policyId: randomUUID(),
    scope: source.scope,
    caseKind: source.caseKind,
    currency: 'EUR',
    liabilityMinorUnits: '6000',
    ruleRefs: manifest.documents,
    waiverRuleRefs: [{ ...manifest.documents[0], clause: 'Synthetic waiver provision' }],
  };
  const mandate = {
    ...appointment,
    appointmentId: randomUUID(),
    personId: randomUUID(),
    eligibleFunctions: ['RecordFeeMovement'],
  };
  saveGrants(registrar);
  await register('RegisterOfficialAppointment', { appointment: mandate }, mandate.appointmentId, {
    qualificationEvidenceRefs: refs,
    compatibilityEvidenceRefs: refs,
  });
  const cashier = {
    ...grant,
    permission: 'cashier',
    caseIds: [caseId],
    personId: mandate.personId,
    appointmentId: mandate.appointmentId,
    appointmentGeneration: mandate.generation,
  };
  const make = (kind, minorUnits, changes = {}) => ({
    ...command('RecordFeeMovement', {
      caseId,
      movementId: randomUUID(),
      kind,
      currency: fee.currency,
      minorUnits,
      receiptEvidence: refs,
      policyId: fee.policyId,
      ...changes,
    }),
    targetId: changes.caseId ?? caseId,
  });
  const liability = make('LIABILITY', '6000');
  saveGrants(cashier);
  assert.deepEqual((await call('GET', '/capabilities')).body.supportedCommands, ['RecordFeeMovement']);
  assert.equal((await send(liability)).body.code, 'FEE_POLICY_UNAVAILABLE');
  saveGrants(clerk);
  assert.deepEqual((await call('GET', path)).body, original);

  const adoption = async (schedule, previous) => {
    saveGrants(registrar);
    const updated = {
      ...bundle,
      bundleId: randomUUID(),
      feePolicies: [...bundle.feePolicies.map((fee) => ({ ...fee, liabilityMinorUnits: '9200' })), schedule],
    };
    const { bundleDigest: _, ...contents } = updated;
    updated.bundleDigest = digest(contents);
    await register('RegisterProcedureBundle', { bundle: updated, authorityEvidence: refs }, updated.bundleId);
    const rules = {
      ...previous,
      revision: String(BigInt(previous.revision) + 1n),
      procedureBundleDigest: updated.bundleDigest,
    };
    await register(
      'ConfirmRuleManifest',
      { manifest: rules, expectedManifestRevision: previous.revision },
      rules.manifestId,
      {
        verifierAttestations: [
          {
            appointmentId: appointment.appointmentId,
            personId: appointment.personId,
            generation: appointment.generation,
            evidenceRefs: refs,
            ruleChangeReview: {
              previousManifestDigest: digest(previous),
              proposedManifestDigest: digest(rules),
              impact: 'Review the revised fee schedule and the treatment of obligations already recorded.',
              evidenceRef: refs[0],
            },
          },
        ],
      },
    );
    saveGrants(cashier);
    return rules;
  };
  await assert.rejects(
    adoption({ ...fee, waiverRuleRefs: [{ ...fee.waiverRuleRefs[0], verification: 'TEXT_VERIFIED' }] }, manifest),
    /RULE_REFERENCES_INCOMPLETE/,
  );
  const edition = await adoption(fee, manifest);
  assert.equal((await send(make('LIABILITY', '5000'))).body.code, 'FEE_LIABILITY_MISMATCH');
  saveGrants({ ...cashier, appointmentGeneration: '99' });
  assert.equal((await send(liability)).body.code, 'CASHIER_MANDATE_REQUIRED');
  saveGrants(cashier);
  const reference = (await submit(liability)).resultRef;
  const feePath = reference.href.slice('/api/v3'.length);
  const movement = (await call('GET', feePath)).body;
  assert.equal(movement.kind, 'LIABILITY');
  assert.equal(movement.minorUnits, '6000');
  assert.equal(movement.manifestDigest, digest(edition));
  assert.equal(movement.recordedByPersonId, cashier.personId);
  assert.equal((await submit(liability)).replayed, true);
  assert.equal((await send(make('LIABILITY', '6000'))).body.code, 'FEE_LIABILITY_ALREADY_RECORDED');
  assert.equal((await send(make('PAID', '2000', { movementId: liability.payload.movementId }))).status, 409);
  assert.equal((await send(make('PAID', '2000', { receiptEvidence: [] }))).body.code, 'FEE_EVIDENCE_REQUIRED');
  assert.equal(
    (await send(make('PAID', '2000', { receiptEvidence: [{ ...refs[0], digest: 'sha256:' + '5'.repeat(64) }] })))
      .status,
    404,
  );
  assert.equal((await call('GET', '/resources/fee-movements?caseId=' + caseId)).body.items.length, 1);
  // Changing today's schedule must not change an already recorded obligation.
  const { liabilityMinorUnits: _liabilityMinorUnits, ...variableFee } = fee;
  await adoption({ ...variableFee, waiverRuleRefs: [] }, edition);
  const paid = await submit(make('PAID', '2000'));
  const waive = make('WAIVED_BY_VERIFIED_RULE', '4000');
  assert.equal((await send(waive)).body.code, 'LOCAL_APPROVAL_REQUIRED');
  const authorize = (cmd) =>
    approve({
      workspaceId: grant.workspaceId,
      meetId: grant.meetId,
      principalId: grant.principalId,
      operation: cmd.operation,
      payloadDigest: digest(cmd.payload),
      validFrom: grant.validFrom,
      validUntil: grant.validUntil,
      authorityId: randomUUID(),
      verifiedByPersonId: randomUUID(),
      verificationMethod: 'Synthetic designated authority confirmed the case-specific waiver and the cited rule.',
      evidenceRefs: refs,
    });
  const tooMuch = make('WAIVED_BY_VERIFIED_RULE', '4001');
  authorize(tooMuch);
  assert.equal((await send(tooMuch)).body.code, 'FEE_AMOUNT_EXCEEDS_AVAILABLE');
  authorize(waive);
  const waived = await submit(waive);
  const waivedRecord = (await call('GET', waived.resultRef.href.slice('/api/v3'.length))).body;
  assert.deepEqual(waivedRecord.waiverRuleRefs, fee.waiverRuleRefs);
  assert.equal(waivedRecord.manifestDigest, movement.manifestDigest);
  assert.ok(waivedRecord.waiverAuthorization.verifiedByPersonId);
  assert.equal(waivedRecord.waiverAuthorization.payloadDigest, digest(waive.payload));
  assert.equal(waivedRecord.waiverAuthorization.validUntil, grant.validUntil);
  await submit(make('REFUNDED', '1200'));
  assert.equal((await send(make('RETAINED', '801'))).body.code, 'FEE_AMOUNT_EXCEEDS_AVAILABLE');
  await submit(make('RETAINED', '800'));
  const registerPath = '/resources/fee-movements?caseId=' + caseId;
  const list = (await call('GET', registerPath)).body;
  assert.equal(list.items.length, 5);
  assert.ok(list.items.some((row) => row.id === paid.resultRef.id));
  saveGrants({ ...cashier, caseIds: [randomUUID()] });
  assert.equal((await call('GET', feePath)).status, 404);
  assert.equal((await call('GET', registerPath)).status, 404);
  assert.equal((await send(liability)).status, 404);
  saveGrants(clerk);
  assert.deepEqual((await call('GET', path)).body, original);
  // An appeal is governed by the rules attached to its original decision.
  const appealId = randomUUID();
  const appeal = { ...source, caseId: appealId, caseKind: 'APPEAL' };
  const { caseKind: _caseKind, facts: _facts, ...receipt } = appeal;
  await submit({
    ...command('RecordAppealReceipt', {
      ...receipt,
      targetDecisionId: decisions[0].decisionId,
      grounds: 'Synthetic appeal grounds.',
    }),
    targetId: appealId,
  });
  saveGrants({ ...cashier, caseIds: [appealId] });
  assert.equal((await send(make('LIABILITY', '6000', { caseId: appealId }))).body.code, 'FEE_POLICY_UNAVAILABLE');
  const newerAppealId = randomUUID();
  saveGrants(clerk);
  await submit({
    ...command('RecordAppealReceipt', {
      ...receipt,
      caseId: newerAppealId,
      targetDecisionId: decisions[1].decisionId,
      grounds: 'Request under the adopted appeal procedure.',
    }),
    targetId: newerAppealId,
  });
  saveGrants({ ...cashier, caseIds: [newerAppealId] });
  const appealFee = bundle.feePolicies[0];
  const forAppeal = { caseId: newerAppealId, policyId: appealFee.policyId };
  assert.equal((await send(make('LIABILITY', '9200', forAppeal))).body.code, 'FEE_LIABILITY_MISMATCH');
  const historical = await submit(make('LIABILITY', '8500', forAppeal));
  const appealRecord = (await call('GET', historical.resultRef.href.slice('/api/v3'.length))).body;
  assert.equal(appealRecord.manifestDigest, decisions[1].proposal.ruleManifestDigest);
  const forbidden = make('WAIVED_BY_VERIFIED_RULE', '8500', forAppeal);
  authorize(forbidden);
  assert.equal((await send(forbidden)).body.code, 'FEE_WAIVER_RULE_REQUIRED');
  const laterCase = randomUUID();
  saveGrants(clerk);
  await submit({ ...command('RecordCaseReceipt', { ...source, caseId: laterCase }), targetId: laterCase });
  saveGrants({ ...cashier, caseIds: [laterCase] });
  const assessed = make('LIABILITY', '3150', { caseId: laterCase });
  assert.equal((await send(assessed)).body.code, 'LOCAL_APPROVAL_REQUIRED');
  authorize(assessed);
  const applied = await submit(assessed);
  assert.ok(
    (await call('GET', applied.resultRef.href.slice('/api/v3'.length))).body.assessmentAuthorization.verifiedByPersonId,
  );
  return { cashier, feePath, movement, registerPath, list, liability };
}
