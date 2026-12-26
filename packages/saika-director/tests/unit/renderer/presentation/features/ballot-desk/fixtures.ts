// SPDX-License-Identifier: Apache-2.0
import {
  ballotDeskContract,
  type BallotSession,
  type BallotHearing,
  type BallotSummary,
} from '@/shared/ipc/contracts/ballotDesk.contract';
import { ok } from '../../../../../helpers/renderer/serviceResponses';
import { receipt } from '../receipt-desk/fixtures';

export const context = {
  origin: 'https://desk.test',
  profileId: crypto.randomUUID(),
  principalId: crypto.randomUUID(),
  personId: crypto.randomUUID(),
  meetId: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
};
export const pins = {
  caseId: crypto.randomUUID(),
  proposalId: crypto.randomUUID(),
  panelId: crypto.randomUUID(),
  panelRevision: '1',
  proposalDigest: 'sha256:' + '1'.repeat(64),
  evidenceCutDigest: 'sha256:' + '2'.repeat(64),
  ballotRevision: '2',
};
export const viewer: BallotHearing['hearing']['viewer'] = {
  personId: context.personId,
  myBallot: null,
  canVote: true,
  canClose: true,
  allowAbstain: false,
  requiresOutstandingReason: false,
  closedBallotIds: [],
};

export function connectResponse(
  mode: BallotSession['mode'] = 'ACTIVE',
  expiresAt = new Date(Date.now() + 90000).toISOString(),
) {
  return ballotDeskContract.procedures.connect.output.parse(ok({ context, mode, expiresAt } satisfies BallotSession));
}
export function hearing(proposalId: string = pins.proposalId): BallotSummary {
  return { proposalId, caseId: pins.caseId, closedCutId: null };
}
const filing = receipt({
  caseId: pins.caseId,
  caseRevision: '2',
  caseKind: 'GENERAL_PROTEST',
  facts: 'A filing',
  scope: { coverage: 'MEET', meetId: context.meetId, eventIds: [], roundIds: [], attemptIds: [], cellIds: [] },
});
const evidenceCutId = crypto.randomUUID();
const target = { targetId: pins.caseId, targetKind: 'PROCEDURE' } as const;
const effectId = crypto.randomUUID(),
  referralId = crypto.randomUUID(),
  submission = crypto.randomUUID();

export function detail(view = viewer, closedCutId: string | null = null): BallotHearing {
  const { caseId, proposalId, evidenceCutDigest, proposalDigest } = pins;
  return {
    hearing: { ...pins, closedCutId, viewer: view },
    filing,
    proposal: {
      caseId,
      proposalId,
      evidenceCutId,
      evidenceCutDigest,
      proposalDigest,
      scope: filing.scope,
      expectedCaseRevision: '2',
      findings: 'Findings',
      reasoning: 'Reasoning',
      affectedTargets: [target],
      effects: [{ effectId, kind: 'REFERRAL_ONLY', target, payload: { externalAuthorityName: 'Panel B', referralId } }],
      ruleRefs: [{ edition: 'One', clause: '9' }],
    },
    evidence: {
      caseId,
      caseRevision: '2',
      cutId: evidenceCutId,
      cutDigest: evidenceCutDigest,
      evidenceIds: [],
      partySubmissionIds: [submission],
      consultationIds: [],
    },
  };
}
export function hearingResponse(value: BallotHearing) {
  return ballotDeskContract.procedures.get.output.parse(ok(value));
}
