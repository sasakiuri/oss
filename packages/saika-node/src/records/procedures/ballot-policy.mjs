// SPDX-License-Identifier: Apache-2.0
// @ts-check
/**
 * @typedef {import('@sasakiuri/saika-protocol/v3').AuthorityPolicy} AuthorityPolicy
 * @typedef {import('@sasakiuri/saika-protocol/v3').SealedBallotCut} SealedBallotCut
 * @typedef {ReturnType<typeof tallyBallots>} Tally
 */

/** @param {ReadonlyArray<Pick<SealedBallotCut['ballots'][number], 'choice'>>} ballots */
export function tallyBallots(ballots) {
  let yes = 0;
  let no = 0;
  for (const ballot of ballots) {
    if (ballot.choice === 'YES') yes++;
    else if (ballot.choice === 'NO') no++;
  }
  return { yes, no, abstain: ballots.length - yes - no, total: ballots.length };
}

/**
 * The chair, rule basis and ballot cut still have to match the command.
 * @param {Pick<AuthorityPolicy, 'tiePolicy' | 'approvalMethod'>} policy
 * @param {Tally} tally
 * @param {SealedBallotCut['outstandingPersonIds']} outstanding
 */
export function permitsCastingVote(policy, tally, outstanding) {
  return (
    policy.tiePolicy === 'RULE_AUTHORIZED_CHAIR_VOTE' &&
    policy.approvalMethod === 'STRICT_MAJORITY' &&
    outstanding.length === 0 &&
    tally.yes > 0 &&
    tally.yes === tally.no
  );
}

/**
 * Decide the ordinary ballots before applying any separately recorded casting vote.
 * Unanimity always requires every eligible member, even if the majority basis is narrower.
 * @param {Pick<AuthorityPolicy, 'majorityBasis' | 'abstentionHandling' | 'approvalMethod'>} policy
 * @param {Tally} tally
 * @param {{eligible: number, present: number}} members
 */
export function approvedByBallots(policy, tally, members) {
  const base =
    policy.majorityBasis === 'ELIGIBLE_MEMBERS'
      ? members.eligible
      : policy.majorityBasis === 'PRESENT_ELIGIBLE'
        ? members.present
        : tally.total;
  const denominator = base - (policy.abstentionHandling === 'EXCLUDE_IF_RULE_PERMITS' ? tally.abstain : 0);
  if (denominator <= 0) return false;
  if (policy.approvalMethod === 'UNANIMOUS') return tally.yes > 0 && tally.yes === members.eligible;
  return policy.approvalMethod === 'STRICT_MAJORITY' && tally.yes * 2 > denominator;
}
