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
