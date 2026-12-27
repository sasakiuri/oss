// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

import { setup } from './support/deliberation.mjs';

test('the desk checks the resource kind and revision before resolving the assigned case', (t) => {
  const f = setup(t);
  const unassigned = { ...f.officials[0], caseIds: [] };
  const read = (kind, revision) => f.store.get(f.workspace, unassigned, kind, f.caseId, revision);
  assert.throws(() => read('routing', '1'), { code: 'NOT_FOUND', status: 404 });
  assert.throws(() => read('cases', '1'), { code: 'INVALID_REVISION', status: 422 });
  assert.throws(() => read('cases'), { code: 'NOT_FOUND', status: 404 });
});

test('a link appointment can read a routed case but neither the initial receipt nor its evidence cut', (t) => {
  const f = setup(t);
  const linker = f.officials[1];
  f.register({ ...f.appointments[1], generation: '2', eligibleFunctions: ['LinkCases'] });
  const readCase = () => f.store.get(f.workspace, linker, 'cases', f.caseId);
  const list = () => f.store.list(f.workspace, linker, 'cases', null, 10);
  assert.throws(readCase, { code: 'MANDATE_REQUIRED', status: 403 });
  assert.deepEqual(list(), []);

  f.route();
  const cut = f.freeze();
  assert.equal(readCase().caseId, f.caseId);
  assert.deepEqual(list(), [f.caseId]);
  assert.throws(() => f.store.get(f.workspace, linker, 'evidence-cuts', cut.cutId), {
    code: 'MANDATE_REQUIRED',
    status: 403,
  });
});

test('an assigned notice clerk can read the decided case and its decision without a panel appointment', (t) => {
  const f = setup(t);
  const [first, second, clerk] = f.officials;
  const meeting = f.open();
  const votes = [meeting.vote(first, 'YES'), meeting.vote(second, 'YES')];
  const decision = meeting.issue(meeting.close(2), votes);
  f.register({ ...f.appointments[2], generation: '2', role: 'CLERK', eligibleFunctions: ['RecordDecisionNotice'] });

  assert.equal(f.store.get(f.workspace, clerk, 'cases', f.caseId).decisionHeadId, decision.decisionId);
  assert.deepEqual(f.store.get(f.workspace, clerk, 'decisions', decision.decisionId), decision);
  assert.throws(() => f.store.get(f.workspace, clerk, 'panels', meeting.snapshot.panelId), {
    code: 'MANDATE_REQUIRED',
    status: 403,
  });
});

test('only the chair can audit with a casting mandate and only the closer may read a summary', (t) => {
  const f = setup(t);
  const [chair, member, closer] = f.officials;
  const meeting = f.open();
  const ids = [meeting.vote(chair, 'YES'), meeting.vote(member, 'NO')];
  const cut = meeting.close(2);
  const read = (actor) => f.store.get(f.workspace, actor, 'ballot-cuts', cut.cutId);
  const appoint = (index, eligibleFunctions) =>
    f.register({ ...f.appointments[index], generation: '2', eligibleFunctions });

  appoint(0, ['RecordCastingVote']);
  appoint(1, ['RecordCastingVote', 'CloseBallot']);
  appoint(2, ['CloseBallot']);
  assert.deepEqual(read(chair), cut);
  assert.throws(() => read(member), { code: 'MANDATE_REQUIRED', status: 403 });
  assert.deepEqual(f.store.list(f.workspace, member, 'ballot-cuts', null, 10), []);

  const { ballots, outstandingPersonIds, outstandingReason, ...summary } = cut;
  assert.equal(ballots.length, 2);
  assert.deepEqual(outstandingPersonIds, []);
  assert.equal(outstandingReason, null);
  assert.deepEqual(read(closer), { ...summary, closedBallotIds: ids.sort() });
  assert.deepEqual(f.store.list(f.workspace, closer, 'ballot-cuts', null, 10), [cut.cutId]);
});

test('a decision governed by a sealed cut requires an audit mandate even from its closer', (t) => {
  const f = setup(t);
  const [chair, member, closer] = f.officials;
  const meeting = f.open();
  const ids = [meeting.vote(chair, 'YES'), meeting.vote(member, 'YES')];
  const decision = meeting.issue(meeting.close(2), ids);
  const read = (actor) => f.store.get(f.workspace, actor, 'decisions', decision.decisionId);
  f.register({ ...f.appointments[0], generation: '2', eligibleFunctions: ['RecordCastingVote'] });
  f.register({ ...f.appointments[2], generation: '2', eligibleFunctions: ['CloseBallot'] });

  assert.deepEqual(read(chair), decision);
  assert.throws(() => read(closer), { code: 'MANDATE_REQUIRED', status: 403 });
});
