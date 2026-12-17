// SPDX-License-Identifier: MIT
// @ts-check
// How signed statements without a test of their own read their signature text. The spectator clock, archived
// collection seals and venue recovery receipts accept only the canonical text of a signature; score replay papers
// and the venue authority witness accept any text Buffer.from decodes to it, such as the same signature without
// its `=` padding.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import { canonicalWireValue as canonical } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { NodeStore } from '../src/app/node-store.mjs';
import { migrateLedger } from '../src/ledger/schema.mjs';
import { authorityPayloadDigest } from '../src/procedure-validation.mjs';
import { CaseStore } from '../src/records/cases/case-store.mjs';
import { openSpectatorClock } from '../src/records/personal/spectator-clock.mjs';
import { createReplay, readReplay, replayRequest } from '../src/records/replay/score-replay-store.mjs';
import { operateWitness } from '../src/venue-authority-witness.mjs';
import { confirmReceivedPrefix } from '../src/venue-recovery.mjs';
import { encodedKey, openVenueAuthorityFence } from '../src/venue-sync/venue-authority-fence.mjs';

import { prepareRecordsOffice } from './support/records-office.mjs';
import { looseBits, unpadded } from './support/signature-text.mjs';
import { testDirectory } from './support/work-dir.mjs';

const sha256 = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

test('the spectator clock accepts only the canonical base64 text of a report signature', (t) => {
  const dir = testDirectory(t, 'spectator-signature');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const observer = generateKeyPairSync('ed25519'),
    official = generateKeyPairSync('ed25519');
  writeFileSync(join(dir, 'observer.pem'), observer.publicKey.export({ type: 'spki', format: 'pem' }));
  writeFileSync(join(dir, 'official.pem'), official.publicKey.export({ type: 'spki', format: 'pem' }));
  const config = {
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    nodeId: randomUUID(),
    spectatorClock: {
      runId: randomUUID(),
      durationSeconds: 600,
      observerKeyFile: 'observer.pem',
      officialKeyFile: 'official.pem',
    },
  };
  const report = openSpectatorClock(db, config, dir);
  assert.ok(report);
  const statement = {
    kind: 'OBSERVED_START',
    workspaceId: config.workspaceId,
    meetId: config.meetId,
    runId: config.spectatorClock.runId,
    ownerNodeId: config.nodeId,
    occurredAt: '2026-12-15T09:00:00.000Z',
    durationSeconds: 600,
  };
  const signature = (key) =>
    sign(null, canonical({ format: 'saika.spectator-clock.v1', statement }), key.privateKey).toString('base64');
  /** @param {{ statement: object, signature: unknown }} input */
  const file = (input) => {
    const bytes = Buffer.from(JSON.stringify(input));
    return report(input, bytes, sha256(bytes));
  };
  const refused = { status: 403, code: 'CLOCK_SIGNATURE_REQUIRED' };
  const observed = signature(observer);
  assert.throws(() => file({ statement, signature: unpadded(observed) }), refused);
  assert.throws(() => file({ statement, signature: signature(official) }), refused);
  assert.throws(() => file({ statement, signature: [...Buffer.from(observed, 'base64')] }), {
    status: 422,
    code: 'INVALID_CLOCK_REPORT',
  });
  assert.equal(file({ statement, signature: observed }), true);
});

test('an archived collection seal accepts only the canonical base64 text of its signature', (t) => {
  const dir = testDirectory(t, 'collection-seal-signature');
  const sealer = generateKeyPairSync('ed25519');
  const config = {
    database: join(dir, 'office.sqlite'),
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    nodeId: randomUUID(),
    ownerEpoch: randomUUID(),
    blobQuotaBytes: 1024 * 1024,
    uploadLifetimeMs: 60000,
  };
  const office = prepareRecordsOffice(config, {
    sealPublicKey: sealer.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  });
  const { principal, approvals, terms, scope, plan, venue } = office;
  const store = new NodeStore(config);
  t.after(() => store.close());
  const submit = (permission, operation, payload, targetId = randomUUID()) =>
    store.submit(
      { ...principal, ...terms, permission, authorityApprovals: approvals },
      Buffer.from(
        JSON.stringify({
          schemaVersion: '3.0',
          operation,
          commandId: randomUUID(),
          targetId,
          workspaceId: config.workspaceId,
          expiresAt: new Date(Date.now() + 60000).toISOString(),
          payload,
        }),
      ),
    );
  /** @param {Buffer} bytes */
  const upload = (bytes) => {
    const file = {
      uploadId: randomUUID(),
      expectedDigest: sha256(bytes),
      expectedSize: String(bytes.length),
      mediaType: 'application/vnd.saika.capture-seal+json',
      scope,
    };
    submit('evidence-submitter', 'BeginBlobUpload', file);
    store.blobs.put(config.workspaceId, principal.principalId, file.uploadId, 0, bytes.length, bytes);
    const { uploadId, expectedDigest, expectedSize } = file;
    submit('evidence-submitter', 'CompleteBlobUpload', { uploadId, expectedDigest, expectedSize });
    return expectedDigest;
  };
  const [segment] = plan.segments;
  const seal = {
    sealId: randomUUID(),
    segmentId: segment.segmentId,
    streamId: segment.streamId,
    sourceGeneration: venue.sourceEpoch,
    firstSeq: '1',
    finalSeq: '0',
    sealRevision: '1',
    basis: 'DEVICE_SEAL',
    evidenceRefs: [],
    supersedesSealId: null,
  };
  const statement = {
    workspaceId: config.workspaceId,
    meetId: config.meetId,
    sourceInstanceId: venue.venueId,
    planId: plan.planId,
    seal,
  };
  const signature = (key = sealer) =>
    sign(
      null,
      Buffer.from('saika.archived-collection-seal.v1\n' + authorityPayloadDigest(statement)),
      key.privateKey,
    ).toString('base64');
  /** @param {string} text */
  const fileSeal = (text) => {
    const original = upload(Buffer.from(JSON.stringify({ statement, signature: text })));
    return submit(
      'venue-result-submitter',
      'SubmitCaptureSeal',
      { seal: { ...seal, evidenceRefs: [{ kind: 'SOURCE_SNAPSHOT', digest: original }] } },
      seal.sealId,
    );
  };
  const refused = { status: 422, code: 'ARCHIVED_SEAL_SIGNATURE_UNVERIFIED' };
  const signed = signature();
  assert.throws(() => fileSeal(unpadded(signed)), refused);
  assert.throws(() => fileSeal(signature(generateKeyPairSync('ed25519'))), refused);
  const reply = fileSeal(signed);
  assert.equal(reply.phase, 'COMMITTED', JSON.stringify(reply));
  assert.equal(reply.resultRef.id, seal.sealId);
});

/**
 * A score replay of one cell with one frame, signed by an archive reviewer (as in tests/score-replay.test.mjs).
 * @param {import('node:test').TestContext} t
 * @param {(paper: Record<string, any>, frame: Record<string, any>) => void} [adapt] Changes the paper before
 *   it is signed.
 * @param {(signature: string, paper: Record<string, any>) => string} [encode] Writes the plan's signature text
 *   once the paper is signed.
 */
function replay(t, adapt = () => {}, encode = (text) => text) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const reviewer = generateKeyPairSync('ed25519');
  const workspaceId = randomUUID(),
    venueId = randomUUID(),
    cellId = randomUUID(),
    participantId = randomUUID();
  const shot = { id: randomUUID(), sequence: 1, mode: 'sighting', score: 9, recorded: false };
  const frame = {
    sourceId: randomUUID(),
    subjectId: randomUUID() + ':relay',
    generation: 'a'.repeat(64),
    revision: 1,
    phase: 'MATCH',
    participants: [{ id: participantId, mode: 'match', shots: [shot] }],
  };
  /** @type {Record<string, any>} */
  const paper = {
    planId: randomUUID(),
    policyId: randomUUID(),
    cellId,
    workspaceId,
    venueId,
    runId: randomUUID(),
    lifecycleEpoch: '0',
    steps: [{ stepId: randomUUID(), first: 0 }],
    frames: [digest(frame)],
    entries: [{ participantId, observationId: shot.id, allowedMode: 'sighting' }],
  };
  adapt(paper, frame);
  /** @param {unknown} value */
  const signed = (value) => sign(null, canonical(value), reviewer.privateKey).toString('base64');
  const session = { dir: testDirectory(t, 'replay-signature'), bootId: randomUUID() };
  const register = () =>
    createReplay(db, {
      format: 'saika.score-replay.v1',
      workspaceId,
      venueId,
      reviewerKey: encodedKey(reviewer.publicKey),
      plans: [{ frames: [frame], paper, signature: encode(signed(paper), paper) }],
    });
  const send = (cmd) => replayRequest(db, Buffer.from(JSON.stringify(cmd)), session);
  const revision = () => readReplay(db, session).cells[0].revision;
  const expiresAt = () => new Date(Date.now() + 60000).toISOString();
  /** A command validated by the wire contract. */
  const command = (operation, payload, expectedControlRevision) =>
    send({
      schemaVersion: '3.0',
      commandId: randomUUID(),
      workspaceId,
      operation,
      targetId: cellId,
      payload,
      expiresAt: expiresAt(),
      ...(expectedControlRevision !== undefined && { expectedControlRevision }),
    });
  /** A replay request in the archive's own format, at the cell's current revision. */
  const request = (operation, payload) =>
    send({
      format: 'saika.score-replay.v1',
      schemaVersion: '3.0',
      commandId: randomUUID(),
      workspaceId,
      operation,
      targetId: cellId,
      payload,
      expiresAt: expiresAt(),
      expectedControlRevision: revision(),
    });
  return { paper, frame, participantId, session, signed, register, command, request, revision };
}

test('a score replay plan accepts any base64 text that decodes to its signature', (t) => {
  for (const encode of [(text) => text, unpadded]) {
    const world = replay(t, undefined, encode);
    world.register();
    assert.equal(
      world.command('CreateCell', { planId: world.paper.planId, policyId: world.paper.policyId }).saved.status,
      'ACTIVE',
    );
  }
  const tampered = replay(t, undefined, (text, paper) => {
    paper.lifecycleEpoch = '1';
    return text;
  });
  assert.throws(tampered.register, { code: 'REPLAY_SIGNATURE_REQUIRED' });
});

test('a filed score change accepts any base64 text that decodes to its signature', (t) => {
  const selection = {
    scopeId: randomUUID(),
    publicationId: randomUUID(),
    edition: '1',
    sourceCutDigest: digest(['cut 1']),
    filedListDigest: digest(['filed list']),
    filedResultRevisions: [{ entryId: randomUUID(), resultRevisionId: randomUUID() }],
  };
  const world = replay(t, (paper, frame) => {
    paper.sheet = { sourceId: frame.sourceId, digest: digest(['sheet']), meetId: randomUUID() };
    paper.selection = selection;
    delete paper.entries;
  });
  world.register();
  world.command('CreateCell', { planId: world.paper.planId, policyId: world.paper.policyId });
  const report = (edition) => ({
    planId: world.paper.planId,
    assessment: {
      scopeId: selection.scopeId,
      filedListDigest: selection.filedListDigest,
      filedResultRevisions: selection.filedResultRevisions,
      publicationId: randomUUID(),
      sourceCutDigest: digest(['cut ' + edition]),
      edition,
    },
  });
  const file = (value, signature) => world.request('FileScoreChange', { report: value, signature });
  const altered = report('2');
  const signature = world.signed(altered);
  altered.assessment.edition = '3';
  assert.equal(file(altered, signature).code, 'REPLAY_CHANGE_MISMATCH');
  const canonicalText = report('2');
  assert.equal(file(canonicalText, world.signed(canonicalText)).saved.review, 'RECONFIRM_SELECTION');
  const unpaddedText = report('3');
  assert.equal(file(unpaddedText, unpadded(world.signed(unpaddedText))).saved.review, 'RECONFIRM_SELECTION');
});

test('an archived day review accepts any base64 text that decodes to its signature', (t) => {
  /** @param {(review: Record<string, any>, signature: string) => unknown} write */
  const continueWith = (write) => {
    const window = {
      interruptedAt: '2026-01-01T15:00:00Z',
      decisionId: randomUUID(),
      grantId: randomUUID(),
      appointmentId: randomUUID(),
      appointmentGeneration: '1',
      manifestDigest: digest(['rules']),
      manifestId: randomUUID(),
      principalId: randomUUID(),
    };
    /** @type {Record<string, any>} */
    let sheet = {};
    const world = replay(t, (paper, frame) => {
      sheet = { planId: paper.planId, sourceId: frame.sourceId, entries: paper.entries };
      paper.sheet = { sourceId: frame.sourceId, digest: digest(sheet), meetId: randomUUID() };
      paper.window = window;
      delete paper.entries;
    });
    const { paper, session, command, revision } = world;
    world.register();
    command('CreateCell', { planId: paper.planId, policyId: paper.policyId });
    writeFileSync(join(session.dir, paper.sheet.sourceId + '.json'), JSON.stringify(sheet));
    const args = {
      runId: paper.runId,
      stepId: paper.steps[0].stepId,
      planDigest: digest(paper),
      lifecycleEpoch: paper.lifecycleEpoch,
    };
    const { readinessToken } = command('PrepareStep', args, revision()).saved;
    assert.equal(command('AuthorizeStep', { ...args, readinessToken }, revision()).saved.action, 'OPENED_SCORE_REVIEW');
    const stopId = randomUUID();
    command('RequestStop', { scope: { kind: 'CELL', id: paper.cellId }, stopId, reason: 'Interrupted by weather' });
    const evidenceRefs = [{ kind: 'DOCUMENT', digest: digest(['stop order']) }];
    assert.ok(command('ClearStop', { stopId, reason: 'Postponed', evidenceRefs }, revision()).saved);
    const review = {
      mode: 'CONTINUE',
      oldRunId: paper.runId,
      planId: paper.planId,
      source: paper.sheet,
      manifestId: window.manifestId,
      grant: {
        workspaceId: paper.workspaceId,
        meetId: paper.sheet.meetId,
        grantId: window.grantId,
        state: 'ACTIVE',
        principalId: window.principalId,
        permission: 'schedule-organizer',
        validFrom: '2026-01-01T00:00:00Z',
        validUntil: '2026-01-06T00:00:00Z',
        requiredUntil: '2026-01-04T16:00:00Z',
        plannedEnd: '2026-01-03T16:00:00Z',
        postponement: {
          decisionId: window.decisionId,
          appointmentId: window.appointmentId,
          appointmentGeneration: '1',
          appointmentCheckedAt: '2026-01-02T10:00:00Z',
          postponedUntil: '2026-01-02T09:00:00Z',
          issuedManifestDigest: window.manifestDigest,
          currentManifestDigest: window.manifestDigest,
          revisedTimetableDigest: digest(['day2']),
          suppliedDigest: digest(['day2']),
        },
      },
    };
    writeFileSync(join(session.dir, paper.cellId + '.day.json'), JSON.stringify(write(review, world.signed(review))));
    return world.request('ContinueScoreReview', { decisionId: window.decisionId, oldRunId: paper.runId });
  };
  assert.equal(continueWith((review, signature) => ({ review, signature })).saved.mode, 'CONTINUE');
  assert.equal(
    continueWith((review, signature) => ({ review, signature: unpadded(signature) })).saved.mode,
    'CONTINUE',
  );
  const tampered = continueWith((review, signature) => ({ review: { ...review, note: 'Added later' }, signature }));
  assert.equal(tampered.code, 'REPLAY_DAY_MISMATCH');
});

test('a filed case review accepts any base64 text that decodes to its signature', (t) => {
  /** @param {(report: Record<string, any>, signature: string) => unknown} write */
  const fileWith = (write) => {
    const caseId = randomUUID(),
      attemptId = randomUUID();
    const world = replay(t, (paper, frame) => {
      paper.cases = [{ caseId, participantId: frame.participants[0].id, attemptId }];
    });
    const { paper, request } = world;
    world.register();
    world.command('CreateCell', { planId: paper.planId, policyId: paper.policyId });
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    migrateLedger(db);
    const { value } = structuredClone(fixtures.find((f) => f.operation === 'RecordCaseReceipt'));
    const meetId = value.payload.scope.meetId;
    const clerk = {
      principalId: randomUUID(),
      personId: randomUUID(),
      permission: 'case-clerk',
      workspaceId: value.workspaceId,
      meetId,
    };
    Object.assign(value.payload, {
      caseId,
      scope: {
        meetId,
        coverage: 'TARGETS',
        eventIds: [randomUUID()],
        roundIds: [],
        cellIds: [paper.cellId],
        attemptIds: [attemptId],
      },
    });
    const entry = new CaseStore(db).receive(value.workspaceId, clerk, value.payload);
    const report = { planId: paper.planId, entry };
    return request('FileCaseReview', write(report, world.signed(report)));
  };
  const accepted = fileWith((report, signature) => ({ report, signature }));
  assert.equal(accepted.saved.caseRevision, '1');
  assert.equal(fileWith((report, signature) => ({ report, signature: unpadded(signature) })).saved.caseRevision, '1');
  const tampered = fileWith((report, signature) => ({ report: { ...report, note: 'Added later' }, signature }));
  assert.equal(tampered.code, 'REPLAY_CASE_MISMATCH');
});

test('a venue recovery receipt accepts only the canonical base64url text of its signature', (t) => {
  const dir = testDirectory(t, 'recovery-signature');
  const receiver = generateKeyPairSync('ed25519');
  // The ledger check after the signature refuses this configuration, which shows the signature was accepted.
  const config = { database: join(dir, 'ledger.sqlite3'), workspaceId: 'unchecked', venueSync: { self: {} } };
  const peer = { send: true, publicKey: receiver.publicKey };
  const statement = { workspaceId: randomUUID(), archiveSha256: 'a'.repeat(64), through: '12' };
  const signature = sign(
    null,
    canonical({ domain: 'saika.venue.recovered-case-register.v1', value: statement }),
    receiver.privateKey,
  ).toString('base64url');
  const confirm = (text) => () => confirmReceivedPrefix(config, peer, { statement, signature: text });
  assert.throws(confirm(signature), /Invalid installation identity/);
  for (const text of [signature + '==', looseBits(signature), Buffer.from(signature, 'base64url').toString('base64')])
    assert.throws(confirm(text), /did not sign this recovery receipt/);
});

test('the venue authority witness and its fence accept any base64 text that decodes to their signatures', (t) => {
  const dir = testDirectory(t, 'authority-signature');
  const workspaceId = randomUUID(),
    nodeId = randomUUID(),
    database = join(dir, 'ledger.sqlite3');
  const witness = join(dir, 'witness.sqlite');
  const { venueAuthorityWitnessPublicKey } = operateWitness('init', witness, { workspaceId, nodeId });
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const config = { database, workspaceId, meetId: randomUUID(), venueAuthorityWitnessPublicKey };
  const fence = openVenueAuthorityFence(db, config, { node: nodeId, epoch: randomUUID() });
  const read = (suffix) => JSON.parse(readFileSync(database + '.authority-' + suffix + '.json', 'utf8'));
  const request = read('request');
  const permit = operateWitness('permit', witness, request);
  writeFileSync(database + '.authority-permit.json', JSON.stringify({ ...permit, signature: 'A'.repeat(88) }));
  assert.equal(fence.permits(), false);
  writeFileSync(
    database + '.authority-permit.json',
    JSON.stringify({ ...permit, signature: unpadded(permit.signature) }),
  );
  assert.equal(fence.permits(), true);
  fence.stopped();
  const stopped = read('stopped');
  assert.throws(() => operateWitness('release', witness, { ...stopped, signature: permit.signature }), /stop receipt/);
  assert.deepEqual(operateWitness('release', witness, { ...stopped, signature: unpadded(stopped.signature) }), {
    released: request.sessionKey,
  });
});
