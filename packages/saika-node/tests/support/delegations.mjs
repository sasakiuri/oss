// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { authorityPayloadDigest } from '../../src/procedure-validation.mjs';

export async function verifyDelegations({
  call,
  command,
  send,
  grant,
  saveGrants,
  refs,
  approve,
  meeting,
  register,
  registrar,
  appointment,
  manifest,
  filing,
  routingPolicy,
}) {
  saveGrants(registrar);
  const file = 'RecordTechnicalMeeting';
  const scope = { ...appointment.scope, coverage: 'EVENTS', eventIds: [randomUUID()] };
  async function appoint(functions) {
    const a = {
      ...appointment,
      appointmentId: randomUUID(),
      personId: randomUUID(),
      eligibleFunctions: functions,
    };
    saveGrants(registrar);
    await register('RegisterOfficialAppointment', { appointment: a }, a.appointmentId, {
      qualificationEvidenceRefs: refs,
      compatibilityEvidenceRefs: refs,
    });
    return a;
  }
  const parent = await appoint([file, 'RouteCase']),
    deputy = await appoint([]),
    successor = await appoint([]);
  const enrollment = (a) => ({
    ...grant,
    permission: 'meeting-recorder',
    personId: a.personId,
    appointmentId: a.appointmentId,
    appointmentGeneration: a.generation,
  });
  async function writeMinutes(a, workScope = scope) {
    saveGrants(enrollment(a));
    const id = randomUUID();
    return send({ ...command(file, { ...meeting.original.payload, meetingId: id, scope: workScope }), targetId: id });
  }
  function instrument(from, to, sourceDelegationId, mayRedelegate, permittedFunctions = [file]) {
    const targetId = randomUUID();
    const payload = {
      parentAppointmentId: from.appointmentId,
      delegateAppointmentId: to.appointmentId,
      permittedFunctions,
      validUntil: grant.validUntil,
      ruleRefs: manifest.documents,
      evidenceRefs: refs,
    };
    const terms = {
      delegationId: targetId,
      delegatingPersonId: from.personId,
      parentGeneration: from.generation,
      delegateGeneration: to.generation,
      scope,
      validFrom: grant.validFrom,
      sourceDelegationId,
      mayRedelegate,
      manifestId: manifest.manifestId,
      manifestRevision: manifest.revision,
    };
    const cmd = { ...command('RecordDelegation', payload), targetId };
    function authorize(changes = {}) {
      saveGrants(registrar);
      approve({
        workspaceId: grant.workspaceId,
        meetId: grant.meetId,
        principalId: grant.principalId,
        authorityId: parent.appointingAuthorityId,
        operation: cmd.operation,
        payloadDigest: authorityPayloadDigest(payload),
        validFrom: grant.validFrom,
        validUntil: grant.validUntil,
        verifiedByPersonId: randomUUID(),
        verificationMethod: 'Checked the signed delegation and the rule adopted for this synthetic meet.',
        evidenceRefs: refs,
        delegationTerms: { ...terms, ...changes },
      });
    }
    return { cmd, authorize };
  }
  assert.equal((await writeMinutes(deputy)).status, 403);
  // Both appointments end on the millisecond. Even part of a millisecond beyond that is uncovered.
  const overrun = instrument(parent, deputy, null, false);
  overrun.cmd.payload.validUntil = grant.validUntil.replace('Z', '1Z');
  overrun.authorize();
  assert.equal((await send(overrun.cmd)).body.code, 'DELEGATION_APPOINTMENT_REQUIRED');

  // Register a future instrument strictly inside a single millisecond and retain its exact boundaries.
  const future = new Date(Date.parse(grant.validUntil) - 30000).toISOString().slice(0, -1);
  const brief = instrument(parent, deputy, null, true);
  brief.cmd.payload.validUntil = future + '5Z';
  brief.authorize({ validFrom: future + '1Z' });
  assert.equal((await send(brief.cmd)).status, 200);
  const extended = instrument(deputy, successor, brief.cmd.targetId, false);
  extended.cmd.payload.validUntil = future + '6Z';
  extended.authorize({ validFrom: future + '1Z' });
  assert.equal((await send(extended.cmd)).body.code, 'REDELEGATION_NOT_AUTHORIZED');
  assert.equal((await writeMinutes(deputy)).status, 403);

  const first = instrument(parent, deputy, null, false);
  first.cmd.payload.evidenceRefs = []; // The registrar has retained the signed instrument with the approval.
  for (const [changes, code] of [
    [{ parentGeneration: '999' }, 'DELEGATION_APPOINTMENT_REQUIRED'],
    [{ manifestRevision: '999' }, 'DELEGATION_MANIFEST_STALE'],
    [{ delegatingPersonId: randomUUID() }, 'DELEGATION_APPOINTMENT_REQUIRED'],
    [{ delegationId: randomUUID() }, 'LOCAL_APPROVAL_REQUIRED'],
  ]) {
    first.authorize(changes);
    assert.equal((await send(first.cmd)).body.code, code);
  }
  first.authorize();
  assert.ok((await call('GET', '/capabilities')).body.supportedCommands.includes('RecordDelegation'));
  const issued = await send(first.cmd);
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  assert.equal((await send(first.cmd)).body.replayed, true);
  const url = '/resources/delegations/' + first.cmd.targetId;
  const original = (await call('GET', url)).body;
  assert.equal(original.terms.delegatingPersonId, parent.personId);
  assert.equal(original.terms.mayRedelegate, false);
  assert.deepEqual(original.evidenceRefs, refs);
  first.authorize({ mayRedelegate: true });
  assert.equal((await send({ ...first.cmd, commandId: randomUUID() })).body.code, 'DELEGATION_ALREADY_RECORDED');
  const filed = await writeMinutes(deputy);
  assert.equal(filed.status, 200, JSON.stringify(filed.body));
  assert.equal((await writeMinutes(deputy, appointment.scope)).status, 403);
  const router = instrument(parent, deputy, null, false, ['RouteCase']);
  router.authorize();
  assert.equal((await send(router.cmd)).status, 200);
  const caseId = randomUUID();
  saveGrants({ ...grant, permission: 'case-clerk' });
  assert.equal(
    (
      await send({
        ...command('RecordCaseReceipt', {
          ...filing,
          caseId,
          caseKind: routingPolicy.decisionKind,
          facts: 'An archived office minute needs review.',
          scope,
        }),
        targetId: caseId,
      })
    ).status,
    200,
  );
  const official = { ...grant, permission: 'procedure-official', personId: deputy.personId, caseIds: [caseId] };
  saveGrants(official);
  const routed = await send({
    ...command('RouteCase', {
      caseId,
      expectedCaseRevision: '1',
      bodyId: null,
      policyId: routingPolicy.policyId,
      admissibility: 'UNDECIDED',
      routeReason: 'Review the enclosed minute.',
    }),
    targetId: caseId,
  });
  assert.equal(routed.status, 200, JSON.stringify(routed.body));
  assert.equal((await call('GET', '/resources/cases/' + caseId)).body.caseRevision, '2');
  const onward = instrument(deputy, successor, first.cmd.targetId, false);
  onward.authorize();
  assert.equal((await send(onward.cmd)).body.code, 'REDELEGATION_NOT_AUTHORIZED');
  assert.equal((await writeMinutes(successor)).status, 403);
  const unsupported = instrument(deputy, successor, null, false);
  unsupported.authorize();
  assert.equal((await send(unsupported.cmd)).body.code, 'DIRECT_APPOINTMENT_REQUIRED');
  const authorized = instrument(parent, deputy, null, true);
  authorized.authorize();
  assert.equal((await send(authorized.cmd)).status, 200);
  const cycle = instrument(deputy, parent, authorized.cmd.targetId, false);
  cycle.authorize();
  assert.equal((await send(cycle.cmd)).body.code, 'DELEGATION_CYCLE');
  const permitted = instrument(deputy, successor, authorized.cmd.targetId, false);
  permitted.authorize({ scope: appointment.scope });
  assert.equal((await send(permitted.cmd)).body.code, 'REDELEGATION_NOT_AUTHORIZED');
  permitted.authorize();
  assert.equal((await send(permitted.cmd)).status, 200);
  assert.equal((await writeMinutes(successor)).status, 200);
  saveGrants(registrar);
  await register(
    'EndOfficialAppointment',
    {
      appointmentId: parent.appointmentId,
      expectedGeneration: parent.generation,
      effectiveAt: new Date().toISOString(),
      reason: 'Office assignment ended.',
      evidenceRefs: refs,
    },
    parent.appointmentId,
  );
  assert.equal((await writeMinutes(deputy)).status, 403);
  assert.equal((await call('GET', '/resources/technical-meetings/' + filed.body.resultRef.id)).status, 200);
  assert.equal((await writeMinutes(successor)).status, 403);
  saveGrants(registrar);
  assert.deepEqual((await call('GET', url)).body, original);
  const direct = { ...successor, generation: String(BigInt(successor.generation) + 1n), eligibleFunctions: [file] };
  await register('RegisterOfficialAppointment', { appointment: direct }, direct.appointmentId, {
    qualificationEvidenceRefs: refs,
    compatibilityEvidenceRefs: refs,
  });
  assert.equal((await writeMinutes(successor)).status, 403);
  assert.equal((await writeMinutes(direct)).status, 200);
  saveGrants(registrar);
  const filedUrl = '/resources/technical-meetings/' + filed.body.resultRef.id;
  const recorder = enrollment(deputy);
  saveGrants(recorder);
  const saved = await call('GET', filedUrl);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.recordedByPersonId, deputy.personId);
  saveGrants(registrar);
  return { url, original, registrar, filedUrl, recorder, filed: saved.body };
}
