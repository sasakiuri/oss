// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The schedule desk (src/schedule-desk.mjs) called in process against a stub office: what each action reads,
// sends and returns, and which refusal a command line that fails several checks receives. The command lines
// themselves are pinned by command-line.test.mjs; desk-tools.test.mjs reads `collection` from a real records office.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';

import schema from '@sasakiuri/saika-protocol/v3/contracts/wire.schema.json' with { type: 'json' };

import { scheduleDesk } from '../src/schedule-desk.mjs';

import { sha256, startStubOffice, wireSample } from './support/stub-office.mjs';

const office = await startStubOffice();
after(() => office.close());
beforeEach(() => office.reset());

/** @param {Record<string, any>} [caps] */
const enroll = (caps) => office.enroll('organizer', caps);
/** @param {any} value */
const write = (value) => office.file(randomUUID() + '.json', value);
const missing = () => join(office.dir, randomUUID() + '.json');

test('collection returns the collection report of a run as the Node sends it, in any mode', async () => {
  const { file } = enroll({ mode: 'RECOVERY' });
  const run = randomUUID();
  const path = 'resources/runs/' + run + '/collection';
  // The report is not read as a wire record.
  const report = { runId: run, state: 'ANY STATE', extra: [1, 2] };
  office.reply(path, report);
  assert.deepEqual(await scheduleDesk('collection', { enrollment: file, run }), report);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);
  office.reply(path, { ...report, runId: randomUUID() });
  await assert.rejects(scheduleDesk('collection', { enrollment: file, run }), {
    message: 'The returned collection report belongs to a different run.',
  });
  office.reset();
  await assert.rejects(scheduleDesk('collection', { enrollment: file, run: 'run-1' }), { message: 'Invalid Id.' });
  assert.deepEqual(office.sent(), ['GET capabilities']);
});

const effectKinds = schema.$defs.DecisionEffect.oneOf.map((branch) => branch.properties.kind.const);
const effect = (/** @type {string} */ kind, /** @type {object} */ payload = {}) =>
  wireSample('DecisionEffect/oneOf/' + effectKinds.indexOf(kind), { payload });

test('hall-return returns the release order of a current, outstanding hall return decision', async () => {
  const official = enroll({ supportedCommands: ['RecordDecisionApplication'] });
  const decisionId = randomUUID();
  const officeHallReturn = { bookingDigest: sha256('Hall booking'), resourceId: randomUUID() };
  const hall = effect('MANUAL_OUTCOME_ONLY', { officeHallReturn });
  const lifecycle = effect('CHANGE_LIFECYCLE');
  const decision = wireSample('DecisionRecord', {
    decisionId,
    decisionRevision: '2',
    recordOrigin: 'NATIVE_ISSUANCE',
    proposal: {
      scope: { meetId: office.meetId },
      affectedTargets: [hall.target, lifecycle.target],
      effects: [hall, lifecycle],
    },
  });
  const current = wireSample('DecisionStatus', {
    decisionId,
    currentHeadId: decisionId,
    reviewStatus: 'CURRENT',
    effectStatus: 'MANUAL_RECONCILIATION_REQUIRED',
  });
  const decisionPath = 'resources/decisions/' + decisionId;
  const statusPath = 'resources/decision-status/' + decisionId;
  const answer = (/** @type {any} */ record, /** @type {any} */ status) => {
    office.reply(decisionPath, record);
    office.reply(statusPath, status);
  };
  const order = {
    kind: 'RELEASE_OFFICE_HALL',
    workspaceId: office.workspaceId,
    meetId: office.meetId,
    decisionId,
    decisionRevision: '2',
    effectId: hall.effectId,
    ...officeHallReturn,
  };
  const release = (/** @type {object} */ fields = {}) =>
    scheduleDesk('hall-return', { enrollment: official.file, decision: decisionId, effect: hall.effectId, ...fields });
  answer(decision, current);
  assert.deepEqual(await release(), order);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + decisionPath, 'GET ' + statusPath]);
  // Only a pending lifecycle change holds the release back.
  answer(decision, { ...current, pendingTargetIds: [hall.target.targetId] });
  assert.deepEqual(await release(), order);

  const outstanding = { message: 'A current, outstanding hall return decision is required.' };
  const proposal = decision.proposal;
  for (const [record, status] of [
    [{ ...decision, decisionId: randomUUID() }, current],
    [{ ...decision, recordOrigin: 'VERIFIED_EXTERNAL_FACT' }, current],
    [{ ...decision, proposal: { ...proposal, scope: { ...proposal.scope, meetId: randomUUID() } } }, current],
    [decision, { ...current, decisionId: randomUUID() }],
    [decision, { ...current, currentHeadId: randomUUID() }],
    [decision, { ...current, reviewStatus: 'UNDER_APPEAL' }],
    [decision, { ...current, effectStatus: 'PENDING' }],
    [decision, { ...current, stayedEffectIds: [hall.effectId] }],
    [decision, { ...current, pendingTargetIds: [lifecycle.target.targetId] }],
  ]) {
    answer(record, status);
    await assert.rejects(release(), outstanding);
  }
  answer(decision, current);
  for (const effectId of [lifecycle.effectId, randomUUID()])
    await assert.rejects(release({ effect: effectId }), outstanding);

  // The enrollment is judged after the IDs and before anything is read.
  const enrollmentRefusal = { message: 'Use the responsible procedure official’s enrollment.' };
  for (const caps of [
    { mode: 'RECOVERY', supportedCommands: ['RecordDecisionApplication'] },
    { supportedCommands: ['ProposeScheduleChange'] },
  ]) {
    office.reset();
    await assert.rejects(release({ enrollment: enroll(caps).file }), enrollmentRefusal);
    assert.deepEqual(office.sent(), ['GET capabilities']);
  }
  for (const fields of [{ decision: 'decision' }, { effect: 'effect' }])
    await assert.rejects(release({ enrollment: enroll({ mode: 'REPLAY' }).file, ...fields }), {
      message: 'Invalid Id.',
    });
});

/** A reviewed proposal of this organizer's meet, with `payload` merged in. */
function proposal(payload = {}, fields = {}) {
  const proposalId = randomUUID();
  return office.command('ProposeScheduleChange', {
    targetId: proposalId,
    payload: { proposalId, affectedScope: { meetId: office.meetId }, ...payload },
    ...fields,
  });
}
const proposalRefusal = { message: 'The proposal must address the enrolled meet and workspace.' };

test('file sends the reviewed proposal and show reads it back, each only as this organizer’s filing', async () => {
  const organizer = enroll({ supportedCommands: ['ProposeScheduleChange'] });
  const cmd = proposal();
  const path = 'resources/schedule-proposals/' + cmd.targetId;
  const filed = (/** @type {object} */ filing = {}, /** @type {object} */ fields = {}) =>
    wireSample('ScheduleProposal', {
      proposalId: cmd.targetId,
      affectedScope: cmd.payload.affectedScope,
      filing: wireSample('ScheduleProposal/properties/filing', {
        filedByPrincipalId: organizer.principalId,
        filedByPersonId: organizer.caps.personId,
        ...filing,
      }),
      ...fields,
    });
  const record = filed();
  office.accept('ProposeScheduleChange', 'schedule-proposals');
  office.reply(path, record);
  assert.deepEqual(await scheduleDesk('file', { enrollment: organizer.file, command: write(cmd) }), record);
  assert.deepEqual(office.sent(), ['GET capabilities', 'POST commands ProposeScheduleChange', 'GET ' + path]);
  assert.deepEqual(office.commands(), [cmd]);
  // Unknown actions must not submit the reviewed proposal, even to the correct enrolled meet.
  office.reset();
  office.accept('ProposeScheduleChange', 'schedule-proposals');
  office.reply(path, record);
  for (const action of ['unknown', 'constructor']) {
    await assert.rejects(scheduleDesk(action, { enrollment: organizer.file, command: write(cmd) }), {
      message: 'Choose attach, file, show, collection or hall-return.',
    });
  }
  assert.deepEqual(office.sent(), []);
  assert.deepEqual(office.commands(), []);

  // Showing reads in any mode, by the proposal ID alone, and only this organizer's filing.
  office.reset();
  office.reply(path, record);
  organizer.caps.mode = 'REPLAY';
  assert.deepEqual(await scheduleDesk('show', { enrollment: organizer.file, proposal: cmd.targetId }), record);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);
  organizer.caps.mode = 'ACTIVE';
  await assert.rejects(scheduleDesk('show', { enrollment: enroll().file, proposal: cmd.targetId }), {
    message: 'The returned filing does not belong to this organizer.',
  });
  await assert.rejects(scheduleDesk('show', { enrollment: organizer.file, proposal: 'proposal' }), {
    message: 'Invalid Id.',
  });

  office.accept('ProposeScheduleChange', 'schedule-proposals');
  for (const reply of [
    filed({}, { proposalId: randomUUID() }),
    filed({}, { affectedScope: { ...cmd.payload.affectedScope, meetId: randomUUID() } }),
    { ...record, filing: undefined },
    filed({ filedByPrincipalId: randomUUID() }),
    filed({ filedByPersonId: randomUUID() }),
  ]) {
    office.reply(path, JSON.parse(JSON.stringify(reply)));
    await assert.rejects(scheduleDesk('show', { enrollment: organizer.file, proposal: cmd.targetId }), {
      message: 'The returned filing does not belong to this organizer.',
    });
    await assert.rejects(scheduleDesk('file', { enrollment: organizer.file, command: write(cmd) }), {
      message: 'The returned filing does not belong to this organizer.',
    });
  }
});

test('file and attach check the reviewed proposal before the enrollment’s commands', async () => {
  const supportedCommands = ['ProposeScheduleChange', 'BeginBlobUpload', 'CompleteBlobUpload'];
  const wrong = [
    office.command('CancelJob'),
    proposal({}, { workspaceId: randomUUID() }),
    { ...proposal(), targetId: randomUUID() },
    proposal({ affectedScope: { meetId: randomUUID() } }),
  ];
  for (const action of ['file', 'attach']) {
    for (const cmd of wrong) {
      office.reset();
      await assert.rejects(
        scheduleDesk(action, { enrollment: enroll({ supportedCommands }).file, command: write(cmd), file: missing() }),
        proposalRefusal,
      );
      assert.deepEqual(office.sent(), ['GET capabilities']);
    }
    // The mode is part of the same check, which comes before the commands the enrollment offers.
    for (const caps of [
      { mode: 'RECOVERY', supportedCommands },
      { mode: 'REPLAY', supportedCommands: [] },
    ])
      await assert.rejects(
        scheduleDesk(action, { enrollment: enroll(caps).file, command: write(proposal()) }),
        proposalRefusal,
      );
    await assert.rejects(
      scheduleDesk(action, { enrollment: enroll({ mode: 'RECOVERY' }).file, command: write(wrong[0]) }),
      proposalRefusal,
    );
    const absent = missing();
    await assert.rejects(scheduleDesk(action, { enrollment: enroll({ mode: 'RECOVERY' }).file, command: absent }), {
      message: `ENOENT: no such file or directory, open '${absent}'`,
    });
  }
  office.reset();
  await assert.rejects(
    scheduleDesk('file', {
      enrollment: enroll({ supportedCommands: ['BeginBlobUpload', 'CompleteBlobUpload'] }).file,
      command: write(proposal()),
    }),
    { message: 'An organizer enrollment is required.' },
  );
  assert.deepEqual(office.sent(), ['GET capabilities']);
});

test('attach uploads a document the reviewed proposal cites, without filing it', async () => {
  const timetable = 'Revised timetable';
  const minutes = 'Signed minutes';
  const cmd = proposal({
    changeDigest: sha256(timetable),
    evidenceRefs: [{ kind: 'SIGNED_MINUTES', digest: sha256(minutes) }],
  });
  const command = write(cmd);
  const evidence = { supportedCommands: ['BeginBlobUpload', 'CompleteBlobUpload'] };
  for (const text of [timetable, minutes]) {
    office.reset();
    const file = office.file(randomUUID() + '.txt', text);
    assert.deepEqual(await scheduleDesk('attach', { enrollment: enroll(evidence).file, command, file }), {
      expectedDigest: sha256(text),
      expectedSize: String(text.length),
    });
    const [begin] = office.commands();
    // The proposal's affected scope is the upload scope.
    assert.deepEqual(begin.payload.scope, cmd.payload.affectedScope);
    assert.equal(begin.payload.mediaType, 'application/octet-stream');
    const { uploadId } = begin.payload;
    assert.deepEqual(office.sent(), [
      'GET capabilities',
      'POST commands BeginBlobUpload',
      'GET resources/blob-uploads/' + uploadId,
      'PUT blob-uploads/' + uploadId + '/content',
      'POST commands CompleteBlobUpload',
      'GET resources/blob-uploads/' + uploadId,
    ]);
  }
  office.reset();
  const uncited = office.file(randomUUID() + '.txt', 'Uncited note');
  await assert.rejects(scheduleDesk('attach', { enrollment: enroll(evidence).file, command, file: uncited }), {
    message: 'This document is not cited by the reviewed proposal.',
  });
  assert.deepEqual(office.sent(), ['GET capabilities']);
  // Both upload commands are needed, and the enrollment is judged before the document is opened.
  for (const supportedCommands of [['BeginBlobUpload'], ['CompleteBlobUpload', 'ProposeScheduleChange']])
    await assert.rejects(
      scheduleDesk('attach', { enrollment: enroll({ supportedCommands }).file, command, file: missing() }),
      {
        message: 'Use the evidence enrollment for the organizer who will file this proposal.',
      },
    );
});
