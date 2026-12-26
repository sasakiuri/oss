// SPDX-License-Identifier: Apache-2.0
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import type * as v3 from '@sasakiuri/saika-protocol/v3';
import { z } from 'zod';
import { acceptedCaseWithdrawal, deskReceipt, receiptDeskContext, DESK_PAGE_SIZE } from './receiptDesk.contract';
import { procedureRequest, procedureView } from './caseProcedure.schema';
import {
  readsWire,
  wireCounter as revision,
  wireDigest as digest,
  wireEvidenceRefs,
  wireId as id,
  wireScope,
  wireTimestamp,
  wireValues,
} from './wire.schema';

const choice = z.enum(wireValues<v3.BallotChoice>()(['YES', 'NO', 'ABSTAIN']));
export const ballotContext = receiptDeskContext.extend({ personId: id });
const session = z.object({
  context: ballotContext,
  expiresAt: wireTimestamp,
  mode: z.enum(['ACTIVE', 'RECOVERY', 'REPLAY']),
});
const ballotPins = z.object({
  caseId: id,
  proposalId: id,
  panelId: id,
  panelRevision: revision,
  proposalDigest: digest,
  evidenceCutDigest: digest,
  ballotRevision: revision,
});
export const hearingState = readsWire<v3.Deliberation>()(
  ballotPins.extend({
    closedCutId: id.nullable(),
    viewer: readsWire<v3.BallotViewer>()(
      z.object({
        personId: id,
        attendance: z
          .object({
            panelRevision: revision,
            recordedPresent: z.boolean(),
            recused: z.boolean(),
            presentCount: z.number().int().min(0).max(32),
          })
          .optional(),
        myBallot: z.object({ ballotId: id, choice }).nullable(),
        canVote: z.boolean(),
        canClose: z.boolean(),
        allowAbstain: z.boolean(),
        requiresOutstandingReason: z.boolean(),
        closedBallotIds: z.array(id).max(32),
      }),
    ),
  }),
);
const procedureTarget = z.object({
  targetKind: z.literal('PROCEDURE'),
  targetId: id,
  expectedRevision: revision.optional(),
  ownerNodeId: id.optional(),
  ownerEpoch: id.optional(),
});
const entryTarget = z.object({
  targetKind: z.literal('ENTRY'),
  targetId: id,
  ownerNodeId: id,
  ownerEpoch: id,
  expectedRevision: revision,
});
/** The ballot desk shows proposals whose targets and effects it can display; other kinds fail to parse. */
export const proposalDetails = readsWire<v3.DecisionProposal, 'affectedTargets' | 'effects'>()(
  z.object({
    proposalId: id,
    caseId: id,
    scope: wireScope,
    evidenceCutId: id,
    evidenceCutDigest: digest,
    proposalDigest: digest,
    expectedCaseRevision: revision,
    findings: z.string(),
    reasoning: z.string(),
    publicExtract: z
      .object({
        reference: z.string(),
        outcome: z.string(),
        reasons: z.string(),
        reviewInstructions: z.string(),
      })
      .optional(),
    ruleRefs: z.array(z.object({ edition: z.string(), clause: z.string() })),
    affectedTargets: z.array(z.union([procedureTarget, entryTarget])).min(1),
    effects: z
      .array(
        z.discriminatedUnion('kind', [
          z.object({
            effectId: id,
            kind: z.literal('AUTHORIZE_RECONSIDERATION'),
            target: procedureTarget.extend({ expectedRevision: revision }),
            payload: z.object({ decisionId: id, permittedScopeDigest: digest }),
          }),
          z.object({
            effectId: id,
            kind: z.literal('REFERRAL_ONLY'),
            target: procedureTarget,
            payload: z.object({ externalAuthorityName: z.string(), referralId: id }),
          }),
          z.object({
            effectId: id,
            kind: z.literal('SET_ADMISSIBILITY'),
            target: procedureTarget,
            payload: z.object({ caseId: id, status: z.literal('INADMISSIBLE'), deadlineDispositionId: z.null() }),
          }),
          z
            .object({
              effectId: id,
              kind: z.literal('SET_ENTRY_STATUS'),
              target: entryTarget,
              payload: z.object({ entryId: id, status: z.enum(['DNS', 'DNF', 'DSQ']) }),
            })
            .refine((effect) => effect.target.targetId === effect.payload.entryId),
          z.object({
            effectId: id,
            kind: z.literal('MANUAL_OUTCOME_ONLY'),
            target: procedureTarget,
            payload: z.object({
              description: z.string(),
              evidenceRefs: wireEvidenceRefs,
              automaticApplication: z.literal(false),
              acceptedWithdrawal: acceptedCaseWithdrawal.optional(),
            }),
          }),
        ]),
      )
      .min(1),
  }),
);
export const ballotCase = readsWire<v3.ProcedureCase>()(
  deskReceipt
    .pick({
      evidenceRefs: true,
      received: true,
      reportedTime: true,
      incidentTime: true,
      caseId: true,
      scope: true,
      caseKind: true,
      appealedDecisionId: true,
      facts: true,
      receiptNumber: true,
      caseRevision: true,
    })
    .extend({
      reconsideration: z
        .object({
          authorizationDecisionId: id,
          previousDecisionId: id,
          previousDecisionRevision: revision,
          permittedScopeDigest: digest,
        })
        .optional(),
    }),
);
export const evidenceDetails = readsWire<v3.EvidenceCut>()(
  z.object({
    caseId: id,
    cutId: id,
    cutDigest: digest,
    caseRevision: revision,
    evidenceIds: z.array(id),
    partySubmissionIds: z.array(id),
    consultationIds: z.array(id),
  }),
);
const hearing = z.object({
  hearing: hearingState,
  filing: ballotCase,
  proposal: proposalDetails,
  evidence: evidenceDetails,
});
const summary = hearingState.pick({ proposalId: true, caseId: true, closedCutId: true });
const page = z.object({ items: z.array(summary).max(DESK_PAGE_SIZE), next: id.nullable() });
/** A vote or closure carries its command identity, so that sending the same request again is one command. */
const ballotCommand = z.object({ context: ballotContext, commandId: id, expiresAt: wireTimestamp, pins: ballotPins });
const vote = ballotCommand.extend({ ballotId: id, choice, replacesBallotId: id.nullable() });
const close = ballotCommand.extend({ outstandingReason: z.string().trim().min(1).max(2000).optional() });

export type BallotContext = z.infer<typeof ballotContext>;
export type BallotSession = z.infer<typeof session>;
export type BallotHearing = z.infer<typeof hearing>;
export type BallotSummary = z.infer<typeof summary>;
export type BallotChoice = z.infer<typeof choice>;
export type BallotRequest = z.infer<typeof vote>;
export type BallotCloseRequest = z.infer<typeof close>;

export const individualReview = readsWire<v3.IndividualReview>()(
  z.object({
    proposalId: id,
    caseId: id,
    personId: id,
    proposalDigest: digest,
    evidenceCutDigest: digest,
    policyId: id,
    policyRevision: revision,
    appointments: z.array(z.object({ appointmentId: id, generation: revision, role: z.string() })),
    consultationIds: z.array(id),
    missingConsultationRoles: z.array(z.string()),
    state: z.enum(
      wireValues<v3.IndividualReview['state']>()([
        'READY',
        'READ_ONLY',
        'CASE_DECIDED',
        'CASE_STALE',
        'CONFLICT_REVIEW_REQUIRED',
        'MANDATE_REQUIRED',
        'CONSULTATION_REQUIRED',
        'CONSULTATION_LIMIT',
        'OWNER_UNAVAILABLE',
      ]),
    ),
  }),
);
export const consultation = readsWire<v3.ConsultationRecord>()(
  z.object({
    consultationId: id,
    consultedRole: z.string(),
    consultedPersonId: id,
    proposalDigest: digest,
    caseId: id,
    proposalId: id,
    evidenceCutDigest: digest,
    response: z.string(),
  }),
);
const individualDetail = hearing
  .omit({ hearing: true })
  .extend({ review: individualReview, advice: z.array(consultation) });
export type IndividualDetail = z.infer<typeof individualDetail>;
const issueIndividual = z.object({
  context: ballotContext,
  commandId: id,
  expiresAt: wireTimestamp,
  caseId: id,
  proposalId: id,
  proposalDigest: digest,
  expectedCaseRevision: revision,
  expectedDecisionHeadId: id.nullable().optional(),
  policyId: id,
  policyRevision: revision,
  appointmentId: id,
  generation: revision,
  consultationIds: z.array(id).max(64),
});
export type IndividualIssue = z.infer<typeof issueIndividual>;

export const ballotDeskContract = defineContract('ballotDesk', {
  individualProposals: query(
    z.object({ context: ballotContext, after: id.nullable() }),
    queryResponseSchema(z.object({ items: z.array(id).max(DESK_PAGE_SIZE), next: id.nullable() })),
  ),
  individualReview: query(z.object({ context: ballotContext, proposalId: id }), queryResponseSchema(individualDetail)),
  issueIndividual: command(issueIndividual, commandDataResponseSchema(id)),
  cases: query(
    z.object({ context: ballotContext, after: id.nullable() }),
    queryResponseSchema(z.object({ items: z.array(id).max(DESK_PAGE_SIZE), next: id.nullable() })),
  ),
  procedure: query(
    z.object({ context: ballotContext, caseId: id, noticeId: id.optional() }),
    queryResponseSchema(procedureView),
  ),
  recordProcedure: command(
    z.object({ context: ballotContext, request: procedureRequest }),
    commandDataResponseSchema(id),
  ),
  connect: query(z.void(), queryResponseSchema(session)),
  list: query(z.object({ context: ballotContext, after: id.nullable() }), queryResponseSchema(page)),
  get: query(z.object({ context: ballotContext, proposalId: id }), queryResponseSchema(hearing)),
  vote: command(vote, commandDataResponseSchema(id)),
  close: command(close, commandDataResponseSchema(id)),
});
