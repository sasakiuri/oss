// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { authorityPayloadDigest } from '../../src/procedure-validation.mjs';
import { receiptEvidence } from '../../src/receipt-evidence.mjs';
import { createArchive, verifyArchive } from '../../src/records/archive/archive-snapshot.mjs';
import { BlobStore } from '../../src/records/evidence/blob-store.mjs';

export async function verifyEvidenceHolds({
  call,
  send,
  command,
  grant,
  caseId,
  uploadId,
  refs,
  saveGrants,
  register,
  registrar,
  appointment,
  approve,
  database,
  quotaBytes,
  custodianProfile,
}) {
  const holdId = randomUUID();
  const mandate = {
    ...appointment,
    appointmentId: randomUUID(),
    personId: randomUUID(),
    eligibleFunctions: ['HoldEvidence', 'ReleaseEvidenceHold'],
  };
  saveGrants(registrar);
  await register('RegisterOfficialAppointment', { appointment: mandate }, mandate.appointmentId, {
    qualificationEvidenceRefs: refs,
    compatibilityEvidenceRefs: refs,
  });
  const custodian = {
    ...grant,
    permission: 'evidence-custodian',
    caseIds: [caseId],
    personId: mandate.personId,
    appointmentId: mandate.appointmentId,
    appointmentGeneration: mandate.generation,
  };
  // Write with a fixed pre-expiry clock; all subsequent HTTPS requests see the real expired deadline.
  const expiredAt = Date.now() - 3600000;
  const expected = Buffer.from('A diagnostic document that was only partly received.');
  const prefix = expected.subarray(0, 11);
  const expectedDigest = 'sha256:' + createHash('sha256').update(expected).digest('hex');
  const makeUpload = (size) => ({
    uploadId: randomUUID(),
    expectedDigest,
    expectedSize: String(size),
    scope: appointment.scope,
    mediaType: 'application/octet-stream',
  });
  const receive = () => {
    const store = new BlobStore(db, { clock: () => expiredAt - 1000, quotaBytes });
    const input = makeUpload(expected.length);
    store.begin(grant.workspaceId, grant.principalId, input, new Date(expiredAt).toISOString());
    store.put(grant.workspaceId, grant.principalId, input.uploadId, 0, expected.length, prefix.subarray(0, 4));
    store.put(grant.workspaceId, grant.principalId, input.uploadId, 4, expected.length, prefix.subarray(4));
    return input.uploadId;
  };
  // The desk selected a different revision of the same length as the declared original.
  const declared = Buffer.from('v1');
  const received = Buffer.from('v2');
  const hash = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const mismatch = { ...makeUpload(declared.length), expectedDigest: hash(declared) };
  saveGrants(grant);
  assert.equal((await send(command('BeginBlobUpload', mismatch))).status, 200);
  assert.equal(
    (
      await call('PUT', '/blob-uploads/' + mismatch.uploadId + '/content', received, {
        'content-type': 'application/octet-stream',
        'content-range': 'bytes 0-1/2',
      })
    ).status,
    200,
  );
  const completion = command('CompleteBlobUpload', {
    uploadId: mismatch.uploadId,
    expectedSize: '2',
    expectedDigest: mismatch.expectedDigest,
  });
  assert.equal((await send(completion)).body.code, 'BLOB_DIGEST_MISMATCH');
  assert.equal((await call('GET', '/blobs/' + mismatch.expectedDigest)).status, 404);
  assert.equal((await call('GET', '/blobs/' + hash(received))).status, 404);
  saveGrants({ ...grant, permission: 'case-clerk' });
  const casePath = '/resources/cases/' + caseId;
  const beforeClaim = (await call('GET', casePath)).body;
  const claim = command('RecordExternalDecisionEvidence', {
    caseId,
    claimedDeciders: [mandate.personId],
    claimedDecisionTime: beforeClaim.received,
    documentDigest: mismatch.expectedDigest,
    summary: 'Purported copy of the signed ruling.',
  });
  assert.equal((await send({ ...claim, targetId: caseId })).status, 404);
  assert.deepEqual((await call('GET', casePath)).body, beforeClaim);
  const db = new DatabaseSync(database);
  let partial, archived, unheld;
  try {
    [partial, archived, unheld] = [receive(), receive(), receive()];
  } finally {
    db.close();
  }
  saveGrants(custodian);
  const place = (id, evidenceIds, reason = 'Preserve the intake exhibit during review.') => ({
    ...command('HoldEvidence', {
      holdId: id,
      caseId,
      evidenceIds,
      reason,
    }),
    targetId: id,
  });
  const cmd = place(
    holdId,
    [uploadId, partial, mismatch.uploadId],
    'Investigate the discrepancy between the declared minutes and the submitted revision.',
  );
  assert.equal((await send(place(randomUUID(), [mismatch.uploadId], '　'))).body.code, 'HOLD_REASON_REQUIRED');
  assert.ok((await call('GET', '/capabilities')).body.supportedCommands?.includes('HoldEvidence'));
  assert.equal((await send(place(randomUUID(), [uploadId, randomUUID()]))).status, 404);
  assert.deepEqual((await call('GET', '/resources/evidence-holds')).body.items, []);
  for (const change of [{ appointmentGeneration: '999' }, { personId: randomUUID() }]) {
    saveGrants({ ...custodian, ...change });
    assert.equal((await send(cmd)).body.code, 'CUSTODIAN_MANDATE_REQUIRED');
  }
  saveGrants(custodian);
  const filed = await send(cmd);
  assert.equal(filed.status, 200, JSON.stringify(filed.body));
  const path = '/resources/evidence-holds/' + holdId;
  const current = (await call('GET', path)).body;
  assert.equal(current.state, 'ACTIVE');
  assert.equal(current.placedByPersonId, mandate.personId);
  assert.deepEqual(current.evidenceIds, [uploadId, partial, mismatch.uploadId]);
  assert.equal(current.caseId, caseId);
  const disputedPath = path + '/uploads/' + mismatch.uploadId + '/received';
  const exhibit = await call('GET', disputedPath);
  assert.equal(exhibit.status, 200, JSON.stringify(exhibit.body));
  assert.equal(exhibit.headers['saika-upload-state'], 'FAILED');
  assert.equal(exhibit.headers['saika-expected-digest'], mismatch.expectedDigest);
  assert.equal(exhibit.headers['saika-expected-size'], mismatch.expectedSize);
  assert.deepEqual(exhibit.body, received);
  assert.notEqual(hash(exhibit.body), mismatch.expectedDigest);
  const inspectHold = (upload, selectedCase = caseId) =>
    receiptEvidence('inspect-hold', {
      custodian: custodianProfile,
      case: selectedCase,
      hold: holdId,
      upload,
    });
  const report = await inspectHold(mismatch.uploadId);
  assert.deepEqual(report, {
    caseId,
    holdId,
    uploadId: mismatch.uploadId,
    uploadState: 'FAILED',
    expectedSize: mismatch.expectedSize,
    receivedSize: String(received.length),
    expectedDigest: mismatch.expectedDigest,
    receivedDigest: hash(received),
  });
  const cli = fileURLToPath(new URL('../../src/receipt-evidence.mjs', import.meta.url));
  await assert.rejects(
    promisify(execFile)(process.execPath, [
      cli,
      'inspect-hold',
      '--custodian',
      custodianProfile,
      '--case',
      caseId,
      '--hold',
      holdId,
      '--upload',
      mismatch.uploadId,
    ]),
    (error) => {
      assert.equal(error.code, 2);
      assert.deepEqual(JSON.parse(error.stdout), report);
      return true;
    },
  );
  await assert.rejects(inspectHold(mismatch.uploadId, randomUUID()), /selected case/);
  const incomplete = await inspectHold(partial);
  assert.equal(incomplete.uploadState, 'CANCELLED');
  assert.equal(incomplete.receivedSize, String(prefix.length));
  assert.equal(incomplete.receivedDigest, hash(prefix));
  assert.equal(incomplete.expectedSize, String(expected.length));
  const accepted = await call('GET', path + '/uploads/' + uploadId + '/received');
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers['saika-upload-state'], 'VERIFIED');
  assert.equal(accepted.headers['saika-expected-digest'], hash(accepted.body));
  const checked = await inspectHold(uploadId);
  assert.equal(checked.uploadState, 'VERIFIED');
  assert.equal(checked.receivedDigest, checked.expectedDigest);
  const overlapId = randomUUID(),
    archivedId = randomUUID();
  assert.equal((await send(place(overlapId, [partial]))).status, 200);
  assert.equal((await send(place(archivedId, [archived, mismatch.uploadId]))).status, 200);
  const prefixPath = '/resources/evidence-holds/' + archivedId + '/uploads/' + archived + '/received';
  const inspect = await call('GET', prefixPath);
  assert.equal(inspect.headers['saika-expected-size'], String(expected.length));
  assert.equal(inspect.headers['saika-expected-digest'], expectedDigest);
  assert.equal(inspect.headers['saika-upload-state'], 'CANCELLED');
  assert.deepEqual(inspect.body, prefix);
  assert.equal((await call('GET', path + '/uploads/' + archived + '/received')).status, 404);
  saveGrants(grant);
  const blobPath = '/resources/blob-uploads/';
  const begin = (payload) => send(command('BeginBlobUpload', payload));
  assert.equal((await begin(makeUpload(0))).status, 200);
  const retained = (await call('GET', blobPath + partial)).body;
  assert.equal(retained.state, 'CANCELLED');
  assert.equal(retained.retainedByHold, true);
  assert.equal(retained.acceptedOffset, String(prefix.length));
  assert.equal(retained.expectedSize, String(expected.length));
  assert.equal((await call('GET', blobPath + unheld)).body.acceptedOffset, '0');
  assert.equal((await call('GET', '/blobs/' + expectedDigest)).status, 404);
  assert.equal(
    (
      await call('PUT', '/blob-uploads/' + partial + '/content', expected.subarray(prefix.length), {
        'content-type': 'application/octet-stream',
        'content-range': 'bytes ' + prefix.length + '-' + (expected.length - 1) + '/' + expected.length,
      })
    ).status,
    410,
  );
  saveGrants(custodian);
  assert.equal((await send(place(randomUUID(), [unheld]))).status, 410);
  assert.equal((await send(cmd)).body.replayed, true);
  assert.equal((await send(place(holdId, [randomUUID()]))).status, 409);
  saveGrants({ ...custodian, caseIds: [randomUUID()] });
  assert.equal((await call('GET', path)).status, 404);
  assert.equal((await call('GET', prefixPath)).status, 404);
  assert.equal((await call('GET', disputedPath)).status, 404);
  assert.equal((await call('GET', '/commands/' + cmd.commandId)).status, 404);
  assert.equal((await send(cmd)).status, 404);
  saveGrants(custodian);
  const decisionId = randomUUID();
  const release = {
    ...command('ReleaseEvidenceHold', {
      holdId,
      expectedHoldRevision: '1',
      authorityDecisionId: decisionId,
      reason:
        'The case authority released this exhibit after reviewing the retention obligations and pending proceedings.',
    }),
    targetId: holdId,
  };
  const approval = {
    workspaceId: grant.workspaceId,
    meetId: grant.meetId,
    principalId: grant.principalId,
    operation: release.operation,
    payloadDigest: authorityPayloadDigest(release.payload),
    validFrom: grant.validFrom,
    validUntil: grant.validUntil,
    authorityId: randomUUID(),
    verifiedByPersonId: randomUUID(),
    verificationMethod: 'Matched the external release instrument to this hold and the signed retention review.',
    evidenceRefs: refs,
    authorityDecisionId: decisionId,
    retentionCleared: true,
    proceedingsCleared: true,
    clearanceEvidenceRefs: refs,
  };
  assert.notEqual((await send(release)).status, 200);
  for (const change of [
    { proceedingsCleared: false },
    { retentionCleared: false },
    { authorityDecisionId: randomUUID() },
    { clearanceEvidenceRefs: [] },
    { clearanceEvidenceRefs: [{ ...refs[0], digest: 'sha256:' + '3'.repeat(64) }] },
  ]) {
    approve({ ...approval, ...change });
    assert.notEqual((await send(release)).status, 200);
    assert.deepEqual((await call('GET', path)).body, current);
  }
  const emptyReason = { ...release, commandId: randomUUID(), payload: { ...release.payload, reason: '　 ' } };
  approve({ ...approval, payloadDigest: authorityPayloadDigest(emptyReason.payload) });
  assert.equal((await send(emptyReason)).body.code, 'HOLD_REASON_REQUIRED');
  assert.deepEqual((await call('GET', path)).body, current);
  approve(approval);
  const result = await send(release);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const released = (await call('GET', path)).body;
  assert.equal(released.state, 'RELEASED');
  assert.equal(released.revision, '2');
  assert.equal(released.release.authorityDecisionId, decisionId);
  assert.equal(released.release.releasedByPersonId, mandate.personId);
  assert.deepEqual(released.release.clearanceEvidenceRefs, refs);
  assert.equal((await send(release)).body.replayed, true);
  assert.equal((await call('GET', disputedPath)).status, 404);
  assert.equal((await call('GET', path + '/uploads/' + partial + '/received')).status, 404);
  saveGrants(grant);
  assert.equal((await send({ ...completion, commandId: randomUUID() })).body.code, 'UPLOAD_QUARANTINED');
  assert.equal((await call('GET', '/blobs/' + mismatch.expectedDigest)).status, 404);
  const cut = join(dirname(database), 'before-last-release');
  const [manifest, cleanup] = await Promise.all([createArchive(database, cut), begin(makeUpload(0))]);
  assert.equal(cleanup.status, 200);
  assert.deepEqual((await call('GET', blobPath + partial)).body, retained);
  const inspection = new DatabaseSync(database, { readOnly: true });
  let used;
  try {
    used = inspection
      .prepare(
        "SELECT SUM(CASE WHEN state='OPEN' AND expires_ms>? THEN expected_size ELSE accepted_offset END) AS total FROM blob_uploads",
      )
      .get(Date.now()).total;
  } finally {
    inspection.close();
  }
  const reservation = makeUpload(quotaBytes - used + 1);
  const capacity = await begin(reservation);
  assert.equal(capacity.status, 413);
  assert.equal(capacity.body.code, 'BLOB_QUOTA_EXCEEDED');
  saveGrants(custodian);
  const overlapPath = '/resources/evidence-holds/' + overlapId + '/uploads/' + partial + '/received';
  assert.deepEqual((await call('GET', overlapPath)).body, prefix);
  const lastDecision = randomUUID();
  const lastRelease = {
    ...release,
    commandId: randomUUID(),
    targetId: overlapId,
    payload: { ...release.payload, holdId: overlapId, authorityDecisionId: lastDecision },
  };
  approve({
    ...approval,
    authorityDecisionId: lastDecision,
    payloadDigest: authorityPayloadDigest(lastRelease.payload),
  });
  assert.equal((await send(lastRelease)).status, 200);
  saveGrants(grant);
  assert.equal((await begin(reservation)).status, 200);
  assert.equal((await call('GET', blobPath + partial)).body.acceptedOffset, '0');
  assert.equal((await call('GET', blobPath + uploadId)).body.state, 'VERIFIED');
  saveGrants(custodian);
  assert.deepEqual((await call('GET', prefixPath)).body, prefix);
  const preserved = await verifyArchive(cut, { sha256: manifest.file.sha256 });
  assert.equal(preserved.state, 'COMPLETE');
  const copy = new DatabaseSync(join(cut, 'snapshot', 'ledger.sqlite3'), { readOnly: true });
  try {
    const reader = new BlobStore(copy, { readOnly: true });
    assert.deepEqual(Buffer.concat([...reader.receivedPrefix(custodian, overlapId, partial).chunks]), prefix);
  } finally {
    copy.close();
  }
  return {
    archived,
    custodian,
    path,
    released,
    activePath: '/resources/evidence-holds/' + archivedId,
    cmd,
    prefixPath,
    prefix,
    disputedPath: '/resources/evidence-holds/' + archivedId + '/uploads/' + mismatch.uploadId + '/received',
    received,
    declaredDigest: mismatch.expectedDigest,
  };
}

/**
 * Runs verifyEvidenceHolds on a node started with support/node-harness.mjs: places and releases holds on the case
 * `caseId` and its verified upload `uploadId` under the meet's appointed officials (`meetingContext`).
 * @param {any} node The value returned by startTestNode.
 */
export function holdCaseEvidence(node, { caseId, uploadId, refs, meetingContext }) {
  const { dir, config, call, command, send, grant, saveGrants, approve } = node;
  return verifyEvidenceHolds({
    custodianProfile: node.enrollment('custodian'),
    call,
    command,
    send,
    grant,
    saveGrants,
    refs,
    caseId,
    database: join(dir, config.database),
    quotaBytes: config.blobQuotaBytes,
    uploadId,
    approve,
    ...meetingContext,
  });
}

export async function verifyHeldArchiveIntegrity(snapshot, root, workspaceId, uploadId) {
  const damaged = join(root, 'damaged-ledger.sqlite3');
  const target = join(root, 'incomplete-archive');
  for (const damage of [
    'DELETE FROM blob_chunks WHERE workspace=? AND upload_id=? AND start_byte=4',
    'UPDATE blob_chunks SET start_byte=start_byte+1 WHERE workspace=? AND upload_id=?',
    'DELETE FROM evidence_hold_items WHERE workspace=? AND upload_id=?',
    "UPDATE blob_uploads SET state='CANCELLED' WHERE workspace=? AND upload_id=?",
  ]) {
    copyFileSync(snapshot, damaged);
    const db = new DatabaseSync(damaged);
    try {
      assert.ok(db.prepare(damage).run(workspaceId, uploadId).changes > 0);
    } finally {
      db.close();
    }
    await assert.rejects(createArchive(damaged, target), /held upload|hold membership/i);
    assert.equal(existsSync(target), false);
  }
}
