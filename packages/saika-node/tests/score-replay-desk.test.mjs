// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { createDesk } from '../src/score-replay-desk.mjs';

test('switching score tabs drops an old selection including a pending confirmation', () => {
  const tabs = [0, 1].map(() => ({
    venueId: randomUUID(),
    workspaceId: randomUUID(),
    cell: { cellId: randomUUID(), runId: randomUUID(), revision: '1', stepId: randomUUID() },
  }));
  const requests = [];
  const desk = createDesk(
    tabs.map((tab) => ({
      read: () => tab,
      submit: (c) => {
        requests.push(c);
        return { saved: { readinessToken: 'score-replay:sample', blockingConditions: [] } };
      },
    })),
  );
  desk.key('p');
  desk.key('s');
  desk.key('tab');
  desk.key('y');
  assert.equal(requests.length, 1);
  desk.key('s');
  desk.key('y');
  assert.equal(requests.length, 1);
  desk.key('p');
  assert.match(desk.key('s'), new RegExp(tabs[1].venueId));
  tabs[1].cell.revision = '2';
  desk.key('y');
  assert.equal(requests.length, 2);
});
