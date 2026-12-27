// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { NodeStore } from '../src/app/node-store.mjs';
import { authorityPayloadDigest as digest, receiptScopeKey } from '../src/procedure-validation.mjs';
import { candidateSources } from '../src/records/results/candidate-sources.mjs';

import { workDirectory } from './support/work-dir.mjs';

test('the meet reconciles expected entries with authenticated venue editions and retains missing and superseded results', (t) => {
  const directory = workDirectory('venue-results');
  const id = randomUUID,
    workspaceId = id(),
    meetId = id(),
    scopeId = id();
  const scope = { meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  const venues = [2, 1].map((n) => ({
    venueId: id(),
    sourceEpoch: id(),
    entryIds: Array.from({ length: n }, () => id()),
  }));
  const rule = { kind: 'RULE', id: id(), revision: '1', digest: digest('adopted rule edition') };
  const engine = { kind: 'ENGINE', id: id(), revision: '2', digest: digest('official results engine') };
  const register = { scopeId, scope, ruleDependencies: [rule, engine], venues };
  const config = {
    database: join(directory, 'central.sqlite'),
    workspaceId,
    meetId,
    nodeId: id(),
    ownerEpoch: id(),
    profileId: id(),
    mode: 'ACTIVE',
    blobQuotaBytes: 1000000,
    uploadLifetimeMs: 600000,
    venueResultRegisters: [register],
  };
  config.receiptDeskRegisters = [
    {
      scopeId,
      scope,
      desks: [{ deskId: config.nodeId, storeEpoch: config.ownerEpoch, channel: 'Office', source: 'LOCAL' }],
    },
  ];
  let store = new NodeStore(config);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const reader = {
    permission: 'candidate-preparer',
    workspaceId,
    meetId,
    principalId: id(),
    scopeId,
    scopeDigest: receiptScopeKey(scope),
  };
  const actors = venues.map((v) => ({
    ...reader,
    permission: 'venue-result-submitter',
    venueId: v.venueId,
    sourceEpoch: v.sourceEpoch,
    principalId: id(),
    personId: id(),
    appointmentId: id(),
    appointmentGeneration: '0',
  }));
  const future = new Date(Date.now() + 600000).toISOString();
  const issue = (actor, cmd) => store.submit(actor, Buffer.from(JSON.stringify(cmd)));
  const overview = (actor = reader) => store.venueResults.page(actor, scopeId, new URLSearchParams());
  assert.equal(overview().rows.filter((row) => row.state === 'AWAITING_SUBMISSION').length, 3);
  assert.equal(overview(actors[1]).rows.length, 1);
  for (const actor of actors) {
    const fixture = structuredClone(
      fixtures.find((f) => f.operation === 'RegisterOfficialAppointment').value.payload.appointment,
    );
    Object.assign(fixture, {
      scope,
      appointmentId: actor.appointmentId,
      personId: actor.personId,
      generation: '0',
      eligibleFunctions: ['SubmitVenueResult'],
      validFrom: new Date(Date.now() - 60000).toISOString(),
      validUntil: future,
    });
    store.db
      .prepare('INSERT INTO authority_registry VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        workspaceId,
        meetId,
        'appointments',
        actor.appointmentId,
        0,
        id(),
        id(),
        'RegisterOfficialAppointment',
        digest(fixture),
        new Date().toISOString(),
        '{}',
        JSON.stringify(fixture),
        Buffer.from('{}'),
      );
  }
  const cmd = (index, previous, sourceRevision, rows, adopted = rule) => {
    const actor = actors[index],
      venue = venues[index],
      submissionId = id();
    const sheet = {
      workspaceId,
      meetId,
      scopeId,
      venueId: venue.venueId,
      sourceEpoch: venue.sourceEpoch,
      sourceRevision,
      submissionId,
      previousSubmissionId: previous,
      registerDigest: overview(actor).registerDigest,
      entries: rows,
    };
    const bytes = Buffer.from(JSON.stringify(sheet));
    const hash = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const mediaType = 'application/vnd.saika.venue-results+json';
    const upload = { uploadId: id(), expectedDigest: hash, expectedSize: String(bytes.length), mediaType, scope };
    store.blobs.begin(workspaceId, actor.principalId, upload, future);
    store.blobs.put(workspaceId, actor.principalId, upload.uploadId, 0, bytes.length, bytes);
    store.blobs.complete(workspaceId, actor.principalId, upload);
    return {
      schemaVersion: '3.0',
      workspaceId,
      operation: 'SubmitVenueResult',
      commandId: id(),
      targetId: submissionId,
      expiresAt: future,
      payload: {
        submissionId,
        expectedMeetRevision: overview(actor).meetRevision,
        manifest: {
          meetId,
          venueId: venue.venueId,
          entryIds: venue.entryIds,
          resultRevisionIds: rows.map((r) => r.resultRevisionId),
          dependencies: [adopted, engine],
          unresolvedCaseIds: [],
          artifactRefs: [
            { digest: hash, sizeBytes: String(bytes.length), mediaType, rendererDigest: digest('test renderer') },
          ],
        },
      },
    };
  };
  const row = (entryId, reportedResult) => ({ entryId, resultRevisionId: id(), reportedResult });
  const firstRow = row(venues[0].entryIds[0], '621.4');
  const first = cmd(0, null, '1', [firstRow]);
  const otherRow = row(venues[1].entryIds[0], '617.0');
  const before = cmd(1, null, '1', [otherRow]);
  const refuse = (changes, code) => {
    const invalid = structuredClone(first);
    invalid.commandId = id();
    Object.assign(invalid.payload.manifest, changes);
    assert.throws(() => issue(actors[0], invalid), { code });
    assert.equal(overview().meetRevision, '0');
  };
  const [sheet] = first.payload.manifest.artifactRefs;
  const otherSheet = cmd(0, null, '1', [row(venues[0].entryIds[1], '605.9')]).payload.manifest.artifactRefs[0];
  refuse({ entryIds: [firstRow.entryId], artifactRefs: [sheet, sheet] }, 'VENUE_ENTRY_REGISTER_CHANGED');
  refuse({ artifactRefs: [sheet, sheet] }, 'DUPLICATE_VENUE_ARTIFACT');
  refuse({ artifactRefs: [sheet, otherSheet] }, 'VENUE_SHEET_IDENTITY_MISMATCH');
  refuse({ resultRevisionIds: [id()] }, 'VENUE_RESULT_VERSIONS_UNVERIFIED');
  assert.equal(issue(actors[0], first).resultRef.id, first.targetId);
  assert.equal(issue(actors[0], first).replayed, true);
  assert.throws(() => issue(actors[1], before), { code: 'MEET_REVISION_CHANGED' });
  const pending = overview();
  assert.deepEqual(pending.rows.map((r) => r.state).sort(), ['AWAITING_SUBMISSION', 'MISSING_ENTRY', 'RECEIVED']);
  assert.ok(
    pending.rows
      .filter((r) => r.state !== 'RECEIVED')
      .every((r) => r.reportedResult === null && r.resultRevisionId === null),
  );
  const other = cmd(1, null, '1', [otherRow]);
  issue(actors[1], other);
  const nextRow = row(venues[0].entryIds[1], 'DNS'),
    corrected = row(firstRow.entryId, '622.0');
  const next = cmd(0, first.targetId, '2', [corrected, nextRow]);
  const fork = cmd(0, first.targetId, '2', [firstRow, nextRow]);
  issue(actors[0], next);
  const readEntry = (actor, submission, entry) => store.venueResults.entry(actor, submission.targetId, entry);
  const initialFiling = readEntry(actors[0], first, firstRow.entryId);
  assert.equal(initialFiling.receipt.previousSubmissionId, null);
  assert.deepEqual(initialFiling.result, { resultRevisionId: firstRow.resultRevisionId, reportedResult: '621.4' });
  assert.deepEqual(readEntry(reader, next, firstRow.entryId).result, {
    resultRevisionId: corrected.resultRevisionId,
    reportedResult: '622.0',
  });
  assert.equal(readEntry(reader, first, nextRow.entryId).result, null);
  assert.throws(() => readEntry(actors[1], next, firstRow.entryId), { code: 'NOT_FOUND' });
  assert.throws(() => readEntry({ ...reader, permission: 'publication-reader' }, next, firstRow.entryId), {
    code: 'NOT_FOUND',
  });
  fork.payload.expectedMeetRevision = overview().meetRevision;
  assert.throws(() => issue(actors[0], fork), { code: 'VENUE_LINEAGE_CHANGED' });
  const unproven = cmd(0, next.targetId, '3', [
    { ...corrected, qualification: { status: 'DNS', sourceDigest: digest('unattached original') } },
    nextRow,
  ]);
  assert.throws(() => issue(actors[0], unproven), { code: 'QUALIFICATION_ORIGINAL_REQUIRED' });
  const reused = cmd(0, next.targetId, '3', [{ ...corrected, reportedResult: '599.0' }, nextRow]);
  assert.throws(() => issue(actors[0], reused), { code: 'RESULT_VERSION_CONFLICT' });
  assert.throws(() => store.venueResults.get(actors[1], next.targetId), { code: 'NOT_FOUND' });
  const all = overview();
  assert.deepEqual(all.rows.map((r) => r.reportedResult).sort(), ['617.0', '622.0', 'DNS']);
  assert.equal(all.meetRevision, '3');
  issue(actors[0], { ...first, commandId: id(), payload: { ...first.payload, expectedMeetRevision: '3' } });
  assert.deepEqual(overview(), all);
  assert.equal(store.venueResults.get(reader, first.targetId).sourceRevision, '1');
  store.close();
  store = new NodeStore(config);
  assert.deepEqual(overview(), all);
  const mismatch = cmd(0, next.targetId, '3', [corrected, nextRow], { ...rule, digest: digest('another edition') });
  issue(actors[0], mismatch);
  assert.ok(
    overview()
      .rows.filter((r) => r.venueId === venues[0].venueId)
      .every((r) => r.ruleStatus === 'REVIEW_REQUIRED'),
  );
  assert.equal(overview().rows.find((r) => r.venueId === venues[1].venueId).ruleStatus, 'MATCHED');
  const cut = candidateSources(store, reader, scopeId, 'FINAL_RESULTS', id());
  assert.equal(cut.procedureProblem, 'PUBLICATION_RULE_NOT_CURRENT');
  assert.deepEqual(cut.receipt.blockers, ['NO_CONFIRMATION']);
  assert.deepEqual(cut.inputSubmissionIds, []);
  assert.deepEqual(cut.sources.find((v) => v.venueId === venues[0].venueId).issues, ['RULE_BASIS_DIFFERS']);
  assert.deepEqual(cut.sources.find((v) => v.venueId === venues[1].venueId).issues, []);
  assert.throws(() => candidateSources(store, actors[0], scopeId, 'FINAL_RESULTS', id()), { code: 'NOT_FOUND' });
  store.close();
  const rotated = venues.map((venue, i) => (i === 0 ? { ...venue, sourceEpoch: id() } : venue));
  store = new NodeStore({ ...config, venueResultRegisters: [{ ...register, venues: rotated }] });
  assert.deepEqual(store.supportedCommands(actors[0]), []);
  assert.ok(
    overview()
      .rows.filter((r) => r.venueId === venues[0].venueId)
      .every((r) => r.state === 'REGISTER_CHANGED' && r.reportedResult === null),
  );
  const oldEpoch = venues[0].sourceEpoch;
  venues[0] = rotated[0];
  actors[0].sourceEpoch = venues[0].sourceEpoch;
  const replacement = cmd(0, mismatch.targetId, '1', [corrected, nextRow]);
  issue(actors[0], replacement);
  store.close();
  venues[0] = { ...venues[0], sourceEpoch: oldEpoch };
  actors[0].sourceEpoch = oldEpoch;
  store = new NodeStore(config);
  const retired = cmd(0, replacement.targetId, '1', [firstRow, nextRow]);
  assert.throws(() => issue(actors[0], retired), { code: 'VENUE_EPOCH_RETIRED' });
  store.db.exec('DROP TABLE venue_qualification_results');
  store.close();
  store = new NodeStore({ ...config, mode: 'RECOVERY' });
  assert.deepEqual(readEntry(reader, first, firstRow.entryId), initialFiling);
});
