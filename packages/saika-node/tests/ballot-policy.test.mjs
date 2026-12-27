// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

import { approvedByBallots, permitsCastingVote, tallyBallots } from '../src/records/procedures/ballot-policy.mjs';

const majority = {
  majorityBasis: 'VALID_VOTES',
  approvalMethod: 'STRICT_MAJORITY',
  abstentionHandling: 'COUNT_IN_DENOMINATOR',
  tiePolicy: 'RULE_AUTHORIZED_CHAIR_VOTE',
};

const tally = (...choices) => tallyBallots(choices.map((choice) => ({ choice })));

test('a strict majority uses the selected membership or ballot count and requires more than half', () => {
  const members = { eligible: 6, present: 4 };
  const present = { ...majority, majorityBasis: 'PRESENT_ELIGIBLE' };
  const eligible = { ...majority, majorityBasis: 'ELIGIBLE_MEMBERS' };
  assert.equal(approvedByBallots(majority, tally('YES', 'NO', 'YES'), members), true);
  assert.equal(approvedByBallots(present, tally('YES', 'NO', 'YES'), members), false);
  assert.equal(approvedByBallots(present, tally('YES', 'YES', 'YES'), members), true);
  assert.equal(approvedByBallots(eligible, tally('YES', 'YES', 'YES'), members), false);
  assert.equal(approvedByBallots(eligible, tally('YES', 'YES', 'YES', 'YES'), members), true);
});

test('only a policy excluding abstentions reduces the denominator', () => {
  const members = { eligible: 2, present: 2 };
  const exclude = { ...majority, abstentionHandling: 'EXCLUDE_IF_RULE_PERMITS' };
  const split = tally('YES', 'ABSTAIN');
  assert.deepEqual(split, { yes: 1, no: 0, abstain: 1, total: 2 });
  assert.equal(approvedByBallots(majority, split, members), false);
  assert.equal(approvedByBallots(exclude, split, members), true);
  assert.equal(approvedByBallots(exclude, tally('ABSTAIN', 'ABSTAIN'), members), false);
  assert.equal(approvedByBallots(majority, tally(), members), false);
});

test('unanimity counts every eligible member and ballots cannot replace external verification', () => {
  const unanimous = { ...majority, approvalMethod: 'UNANIMOUS' };
  const external = { ...majority, approvalMethod: 'DOCUMENTED_EXTERNAL' };
  const votes = tally('YES', 'YES');
  assert.equal(approvedByBallots(unanimous, votes, { eligible: 2, present: 2 }), true);
  assert.equal(approvedByBallots(unanimous, votes, { eligible: 3, present: 2 }), false);
  assert.equal(approvedByBallots(unanimous, tally(), { eligible: 0, present: 0 }), false);
  assert.equal(approvedByBallots(external, votes, { eligible: 2, present: 2 }), false);
});

test('a casting vote needs a complete, nonempty tie and explicit authority under strict majority', () => {
  const tie = tally('YES', 'NO');
  assert.equal(permitsCastingVote(majority, tie, []), true);
  assert.equal(permitsCastingVote(majority, tie, ['absent']), false);
  assert.equal(permitsCastingVote(majority, tally('ABSTAIN'), []), false);
  assert.equal(permitsCastingVote(majority, tally('YES', 'NO', 'NO'), []), false);
  assert.equal(permitsCastingVote({ ...majority, tiePolicy: 'REFER' }, tie, []), false);
  assert.equal(permitsCastingVote({ ...majority, approvalMethod: 'UNANIMOUS' }, tie, []), false);
});
