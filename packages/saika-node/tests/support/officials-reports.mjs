// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

export async function verifyOfficialsReports({
  call,
  command,
  send,
  saveGrants,
  grant,
  refs,
  register,
  registrar,
  appointment,
  filing,
  bundle,
}) {
  const [td, chair] = bundle.reportPolicies;
  const enroll = async (role) => {
    saveGrants(registrar);
    const author = {
      ...appointment,
      role,
      appointmentId: randomUUID(),
      personId: randomUUID(),
      eligibleFunctions: ['GenerateOfficialsReport', 'RecordReportDispatch'],
    };
    await register('RegisterOfficialAppointment', { appointment: author }, author.appointmentId, {
      qualificationEvidenceRefs: refs,
      compatibilityEvidenceRefs: refs,
    });
    return {
      ...grant,
      permission: 'report-official',
      personId: author.personId,
      appointmentId: author.appointmentId,
      appointmentGeneration: author.generation,
    };
  };
  const delegate = await enroll('TECHNICAL_DELEGATE'),
    chairman = await enroll('JURY_CHAIR');
  const preview = (policy) => call('GET', '/report-inputs/' + policy.policyId);
  const read = (ref) => call('GET', ref.href.slice('/api/v3'.length));
  const generated = [];
  for (const [policy, other, actor] of [
    [td, chair, delegate],
    [chair, td, chairman],
  ]) {
    saveGrants(actor);
    assert.equal((await preview(other)).status, 403);
    const view = await preview(policy);
    assert.equal(view.status, 200, JSON.stringify(view.body));
    const { cut, cutDigest } = view.body;
    assert.equal(cut.recipient, policy.recipient);
    assert.deepEqual(
      cut.deadlinePolicy,
      bundle.deadlinePolicies.find((p) => p.policyId === policy.deadlinePolicyId) ?? null,
    );
    assert.deepEqual(cut.ruleRefs, policy.ruleRefs);
    assert.equal(cut.reportKind, policy.reportKind);
    assert.ok(cut.cases.length > 0);
    assert.ok(cut.cases.every((c) => policy.caseKinds.includes(c.caseKind)));
    const id = randomUUID();
    const issue = {
      ...command('GenerateOfficialsReport', {
        reportId: id,
        scope: policy.scope,
        reportKind: policy.reportKind,
        recipientPolicyId: policy.policyId,
        cutDigest,
      }),
      targetId: id,
    };
    const stale = {
      ...issue,
      commandId: randomUUID(),
      payload: { ...issue.payload, cutDigest: 'sha256:' + '0'.repeat(64) },
    };
    assert.equal((await send(stale)).body.code, 'REPORT_CUT_CHANGED');
    const filed = await send(issue);
    assert.equal(filed.status, 200, JSON.stringify(filed.body));
    assert.equal((await send(issue)).body.replayed, true);
    const job = (await read(filed.body.resultRef)).body;
    assert.equal(job.state, 'SUCCEEDED');
    assert.equal(job.inputDigest, cutDigest);
    assert.equal(job.bundleDigest, bundle.bundleDigest);
    const report = (await read(job.resultRef)).body;
    assert.equal(report.artifact.author.personId, actor.personId);
    assert.deepEqual(report.artifact.cut, cut);
    const raw = (await call('GET', '/resources/officials-reports/' + id + '/document')).body;
    assert.equal(report.artifactDigest, 'sha256:' + createHash('sha256').update(raw).digest('hex'));
    assert.deepEqual(JSON.parse(raw), report.artifact);
    generated.push({ id, cut, cutDigest, raw, actor, artifactDigest: report.artifactDigest });
  }
  const [technical, jury] = generated;
  assert.notEqual(technical.cutDigest, jury.cutDigest);
  assert.ok(technical.cut.cases.some((c) => c.referrals.length > 0));
  assert.ok(jury.cut.cases.some((c) => c.decisions.some((d) => d.notices.length > 0)));
  assert.ok(jury.cut.cases.some((c) => c.outstanding.length > 0));
  saveGrants(delegate);
  const eventScope = { ...td.scope, coverage: 'EVENTS', eventIds: [randomUUID()] };
  const narrow = await call(
    'GET',
    '/report-inputs/' + td.policyId + '?scope=' + encodeURIComponent(JSON.stringify(eventScope)),
  );
  assert.equal(narrow.status, 200);
  assert.deepEqual(narrow.body.cut.cases, []);
  saveGrants({ ...grant, permission: 'case-clerk' });
  const caseId = randomUUID();
  const late = command('RecordCaseReceipt', { ...filing, caseId, caseKind: td.caseKinds[0], scope: td.scope });
  assert.equal((await send({ ...late, targetId: caseId })).status, 200);
  saveGrants(delegate);
  const changed = (await preview(td)).body;
  assert.notEqual(changed.cutDigest, technical.cutDigest);
  assert.ok(changed.cut.cases.some((item) => item.caseId === caseId));
  const replacementId = randomUUID();
  const outdated = command('GenerateOfficialsReport', {
    reportId: replacementId,
    scope: td.scope,
    reportKind: td.reportKind,
    recipientPolicyId: td.policyId,
    cutDigest: technical.cutDigest,
  });
  assert.equal((await send({ ...outdated, targetId: replacementId })).body.code, 'REPORT_CUT_CHANGED');
  const dispatch = (changes = {}) => {
    const payload = {
      reportId: technical.id,
      artifactDigest: technical.artifactDigest,
      channel: td.allowedChannels[0],
      recipient: td.recipient,
      dispatchEvidence: refs,
      receivedEvidence: [],
      ...changes,
    };
    return { ...command('RecordReportDispatch', payload), targetId: technical.id };
  };
  assert.equal((await send(dispatch({ artifactDigest: jury.artifactDigest }))).body.code, 'REPORT_DISPATCH_MISMATCH');
  assert.equal((await send(dispatch({ recipient: chair.recipient }))).body.code, 'REPORT_DISPATCH_MISMATCH');
  assert.equal((await send(dispatch({ channel: 'PUBLIC' }))).body.code, 'REPORT_DISPATCH_MISMATCH');
  assert.equal((await send(dispatch({ receivedEvidence: refs }))).body.code, 'REPORT_DISPATCH_EVIDENCE_REQUIRED');
  assert.equal(
    (await send(dispatch({ dispatchId: randomUUID(), dispatchEvidence: [], receivedEvidence: refs }))).status,
    404,
  );
  const sent = await send(dispatch());
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const proof = (await read(sent.body.resultRef)).body;
  assert.equal(proof.state, 'DISPATCHED');
  assert.deepEqual(proof.receivedEvidence, []);
  assert.deepEqual((await send(dispatch())).body.resultRef, sent.body.resultRef);
  const acknowledgment = await send(
    dispatch({ dispatchId: proof.entryId, dispatchEvidence: [], receivedEvidence: refs }),
  );
  assert.equal(acknowledgment.status, 200, JSON.stringify(acknowledgment.body));
  const received = (await read(acknowledgment.body.resultRef)).body;
  assert.equal(received.state, 'RECEIPT_RECORDED');
  assert.equal(received.dispatchId, proof.entryId);
  assert.deepEqual(received.receivedEvidence, refs);
  assert.deepEqual((await read(sent.body.resultRef)).body, proof);
  assert.deepEqual(
    (await call('GET', '/resources/officials-reports/' + technical.id + '/document')).body,
    technical.raw,
  );
  saveGrants(chairman);
  assert.equal((await read(acknowledgment.body.resultRef)).status, 404);
  assert.equal((await send(dispatch())).status, 404);
  assert.equal((await call('GET', '/commands/' + sent.body.commandId)).status, 404);
  saveGrants(delegate);
  assert.equal((await call('GET', '/resources/officials-reports/' + jury.id)).status, 404);
  saveGrants({ ...grant, permission: 'case-clerk' });
  assert.equal((await preview(td)).status, 404);
  assert.equal((await call('GET', '/resources/officials-reports/' + technical.id)).status, 404);
  return {
    technical,
    jury,
    dispatchRef: sent.body.resultRef,
    receiptRef: acknowledgment.body.resultRef,
    proof,
    received,
  };
}
