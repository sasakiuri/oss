// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID, X509Certificate } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { enroll } from '../../src/enrollment.mjs';

import { issueCertificate } from './certificates.mjs';

export async function verifyCaseCustody(t, { dir, call, saveGrants, refs, handover }) {
  const file = (name) => join(dir, name);
  const grantsFile = file('grants.json');
  const initial = readFileSync(grantsFile);
  t.after(() => writeFileSync(grantsFile, initial));
  const { registrar, register, appointment } = handover.meetingContext;
  const caseId = handover.transferredCaseId;
  const path = '/resources/cases/' + caseId;
  const options = { config: file('node.json'), request: file('custody-request.json') };
  const approval = {
    workspaceId: registrar.workspaceId,
    meetId: registrar.meetId,
    operatorId: randomUUID(),
    authorizationRef: 'Signed records-office handover',
  };
  function operator(name, personId) {
    issueCertificate(dir, name, 'client');
    const certificate = file(name + '.pem');
    const grantId = randomUUID();
    writeFileSync(
      options.request,
      JSON.stringify({
        ...approval,
        grantId,
        principalId: randomUUID(),
        personId,
        permission: 'procedure-official',
        caseIds: [caseId],
        certificateFingerprint256: new X509Certificate(readFileSync(certificate)).fingerprint256,
        validFrom: new Date().toISOString(),
        validUntil: registrar.validUntil,
      }),
    );
    const tokenFile = file(name + '.token');
    assert.equal(enroll('issue', { ...options, certificate, tokenFile }), 'issued');
    const headers = { authorization: 'Bearer ' + readFileSync(tokenFile, 'utf8').trim() };
    return { grantId, get: (target, identity = name) => call('GET', target, null, headers, identity) };
  }

  saveGrants(registrar);
  const outgoing = operator('outgoing', appointment.personId);
  const before = await outgoing.get(path);
  assert.equal(before.status, 200);
  const { caseDigest, closureRecord, receiptNumber } = before.body;
  assert.equal(closureRecord.closure, 'CLOSED_UNRESOLVED');
  assert.equal(closureRecord.closedByPersonId, appointment.personId);
  const custody = closureRecord.handover;
  assert.deepEqual(custody.outstandingObligations, ['The separate appeal remains open.']);
  assert.ok(custody.nextAction && custody.acceptanceEvidence.length && custody.notificationEvidence.length);

  const incoming = operator('successor', custody.responsiblePersonId);
  assert.equal((await incoming.get(path, 'outgoing')).status, 403);
  assert.equal((await incoming.get(path)).status, 403);

  const successor = {
    ...appointment,
    appointmentId: randomUUID(),
    personId: custody.responsiblePersonId,
    eligibleFunctions: ['CloseProcedureCase'],
  };
  await register('RegisterOfficialAppointment', { appointment: successor }, successor.appointmentId, {
    qualificationEvidenceRefs: refs,
    compatibilityEvidenceRefs: refs,
  });
  writeFileSync(options.request, JSON.stringify({ ...approval, grantId: outgoing.grantId }));
  assert.equal(enroll('revoke', options), 'revoked');
  assert.equal((await outgoing.get(path)).status, 403);
  const after = await incoming.get(path);
  assert.equal(after.status, 200);
  assert.equal(after.body.receiptNumber, receiptNumber);
  assert.equal(after.body.caseDigest, caseDigest);
  assert.deepEqual(after.body.closureRecord, closureRecord);
  assert.equal((await incoming.get('/resources/cases/' + handover.caseId)).status, 404);
  await register(
    'EndOfficialAppointment',
    {
      appointmentId: successor.appointmentId,
      expectedGeneration: successor.generation,
      effectiveAt: new Date().toISOString(),
      reason: 'Records custody assignment ended',
      evidenceRefs: refs,
    },
    successor.appointmentId,
  );
  assert.equal((await incoming.get(path)).status, 403);
}
