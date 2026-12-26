// SPDX-License-Identifier: Apache-2.0
import type * as v3 from '@sasakiuri/saika-protocol/v3';
import { z } from 'zod';
import { acceptedCaseWithdrawal, caseHandover, deskReceipt } from './receiptDesk.contract';
import {
  readsWire,
  wireCounter as revision,
  wireDigest as digest,
  wireEvidenceRefs,
  wireId as id,
  wireScope,
  wireTemporalEvidence,
  wireTimestamp as timestamp,
  wireValues,
  writesWire,
} from './wire.schema';

const routingPin = readsWire<v3.RoutingPolicyPin>()(z.object({ policyRevision: revision, manifestDigest: digest }));
const ruleClauses = z.array(z.object({ edition: z.string(), clause: z.string() }));
const noticeState = z.enum(
  wireValues<v3.DecisionNoticeState>()([
    'PENDING',
    'PARTIALLY_RECEIVED',
    'RECIPIENTS_CONFIRMED',
    'RECIPIENT_REVIEW_REQUIRED',
  ]),
);
const appealSource = z.object({
  caseId: id,
  receiptNumber: id,
  deadlinePolicy: z
    .object({
      policyId: id,
      trigger: z.enum(
        wireValues<v3.DeadlinePolicy['trigger']>()([
          'OFFICIAL_POSTING',
          'DECISION_ANNOUNCEMENT',
          'PERSONAL_NOTICE',
          'INCIDENT',
          'ROUND_END',
          'BEFORE_NEXT_ACTION',
          'IMMEDIATE_REVIEW',
          'NOT_APPLICABLE',
          'FIXED_TIME',
          'DETERMINATION_REQUIRED',
        ]),
      ),
      durationSeconds: revision.nullable(),
      fixedAt: timestamp.nullable(),
      boundary: z.enum(wireValues<v3.DeadlineBoundary>()(['INCLUSIVE', 'EXCLUSIVE', 'OFFICIAL_REVIEW'])),
      ruleRefs: ruleClauses,
    })
    .nullable(),
  service: z
    .object({
      statusRevision: revision,
      noticeState: noticeState.nullable(),
      noticeIds: z.array(id).max(1000),
    })
    .nullable(),
});
/** Appeal notices serve a case decision, so the case and decision are required. */
export const appealNotice = readsWire<Extract<v3.NoticeRecord, { publicationId: null }>, 'caseId' | 'decisionId'>()(
  z.object({
    noticeId: id,
    caseId: id,
    decisionId: id,
    channel: z.string(),
    purpose: z.string(),
    recipientRefs: z.array(id),
    servedContentDigest: digest,
    fact: wireTemporalEvidence,
    service: z
      .object({
        event: z.enum(
          wireValues<v3.NoticeServiceEvent['event']>()(['DISPATCHED', 'RECEIVED', 'REFUSED', 'UNDELIVERABLE']),
        ),
        decisionRevision: revision,
        sourceNoticeId: id.nullable(),
        copyVerificationRefs: wireEvidenceRefs,
        copyCorrection: z
          .object({
            originalNoticeId: id,
            authorityPolicyId: id,
            policyRevision: revision,
            changedFields: z
              .array(z.enum(['findings', 'reasoning']))
              .min(1)
              .max(2),
            reason: z.string().min(1).max(2000),
          })
          .optional(),
      })
      .optional(),
    serviceEntry: z
      .object({
        recordedAt: timestamp,
        recordedByPersonId: id,
        deadlineReview: z.enum(
          wireValues<v3.NoticeServiceEntry['deadlineReview']>()([
            'NOT_APPLICABLE',
            'OFFICIAL_REVIEW_REQUIRED',
            'NO_TRIGGER_FROM_DISPATCH',
          ]),
        ),
      })
      .optional(),
  }),
);
export const procedureView = deskReceipt.extend({
  decisionHeadId: id.nullable(),
  referral: deskReceipt.shape.referral.unwrap().extend({ evidenceRefs: wireEvidenceRefs.optional() }).optional(),
  selectedAppealNotice: appealNotice.optional(),
  deskActions: z.object({
    noticeState: noticeState.optional(),
    appealSource: appealSource.optional(),
    appealMeritsHandoff: z.object({ admissionDecisionId: id, policyId: id, policyPin: routingPin }).optional(),
    rehearingOrder: z
      .object({ decisionId: id, originalDecisionId: id, unresolvedIssues: z.array(z.string().min(1)).min(1).max(64) })
      .optional(),
    officeCopyDelivery: z
      .object({
        state: z.enum(
          wireValues<NonNullable<v3.CaseDeskActions['officeCopyDelivery']>['state']>()([
            'SCHEDULED',
            'AWAITING_NOTICE',
            'WITHIN_APPROVED_PERIOD',
            'EXPIRED',
            'REVIEW_REQUIRED',
            'CORRECTION_REQUIRED',
            'CORRECTION_OVERDUE',
          ]),
        ),
        change: z.object({
          fromDesk: z.string(),
          toDesk: z.string(),
          validFrom: timestamp,
          validUntil: timestamp,
          impact: z.string(),
          recheckCondition: z.string(),
          correction: z
            .object({
              findingDigest: digest,
              workOrderCaseId: id,
              responsiblePersonId: id,
              dueAt: timestamp,
            })
            .optional(),
          ruleRef: z.object({ edition: z.string(), clause: z.string() }),
          changeDigest: digest,
        }),
      })
      .optional(),
    entryApplicationReview: z
      .object({ pendingEntryIds: z.array(id).max(1000), changedEntryIds: z.array(id).max(1000) })
      .optional(),
    decisionEffectStatus: z
      .enum(
        wireValues<v3.DecisionEffectStatus>()([
          'PENDING',
          'PARTIALLY_APPLIED',
          'APPLIED',
          'MANUAL_RECONCILIATION_REQUIRED',
        ]),
      )
      .optional(),
    appealReview: z
      .object({
        decisionId: id,
        decisionRevision: revision,
        issuedManifestDigest: digest,
        appealPolicyId: id,
        admissibilityAuthorityPolicyId: id,
        ordinaryAppealAllowed: z.boolean(),
        automaticStay: z.enum(wireValues<v3.AutomaticStay>()(['NONE', 'RULE_DEFINED_SCOPE'])).optional(),
        standing: z
          .array(
            z.enum(
              wireValues<v3.AppealStandingCategory>()(['ATHLETE', 'TEAM_REPRESENTATIVE', 'OTHER_RULE_AUTHORIZED']),
            ),
          )
          .min(1)
          .max(8)
          .optional(),
        correctionAuthority: z
          .object({
            policyId: id,
            policyRevision: revision,
            authorityRoles: z.array(z.string().min(1)).min(1),
          })
          .nullable()
          .optional(),
        finalityRuleRefs: ruleClauses,
      })
      .optional(),
    routePolicyIds: z.array(id),
    latestTranslationCorrectionId: id.optional(),
    externalProcedures: z
      .array(
        z.object({
          policyId: id,
          referralAuthorities: z.array(z.string().min(1).max(200)).min(1).max(128),
          policyPin: routingPin,
        }),
      )
      .optional(),
    hearingPolicies: z
      .array(
        z.object({
          policyId: id,
          method: z.enum(['INDIVIDUAL', 'PANEL']),
          authorityRoles: z.array(z.string().min(1)).min(1),
          policyPin: routingPin,
        }),
      )
      .optional(),
    canLink: z.boolean(),
    referralAuthorities: z.array(z.string().min(1).max(200)).max(128),
    canCloseHandover: z.boolean(),
    canCloseAfterReferral: z.boolean().optional(),
    acceptedWithdrawal: acceptedCaseWithdrawal.optional(),
    canCloseResolved: z.boolean().optional(),
    canCloseInadmissible: z.boolean().optional(),
    noticeIds: z.array(id).max(1000),
    applicationBarrierId: id.nullable(),
  }),
});
const reason = z.string().trim().min(1).max(2000);
const caseId = id;
const expectedCaseRevision = revision;
export const caseRelations = wireValues<v3.LinkCasesCommand['payload']['relation']>()([
  'SAME_INCIDENT',
  'RELATED_EFFECTS',
  'APPEAL_OF',
  'JURISDICTION_CONFLICT',
]);
type ProcedureCommand =
  v3.RouteCaseCommand | v3.LinkCasesCommand | v3.ReferToExternalAuthorityCommand | v3.CloseProcedureCaseCommand;
/** The procedure commands the desk sends: each action is a wire command's operation and payload. */
export const procedureAction = writesWire<
  ProcedureCommand extends infer C ? (C extends ProcedureCommand ? Pick<C, 'operation' | 'payload'> : never) : never
>()(
  z.discriminatedUnion('operation', [
    z.object({
      operation: z.literal('RouteCase'),
      payload: z.object({
        caseId,
        expectedCaseRevision,
        policyId: id,
        bodyId: z.null(),
        admissibility: z.enum(['UNDECIDED', 'ADMISSIBLE']),
        policyPin: routingPin.optional(),
        routeReason: reason,
      }),
    }),
    z.object({
      operation: z.literal('LinkCases'),
      payload: z.object({ caseIds: z.array(id).min(2).max(128), relation: z.enum(caseRelations), reason }),
    }),
    z.object({
      operation: z.literal('ReferToExternalAuthority'),
      payload: z.object({
        caseId,
        expectedCaseRevision,
        authorityName: z.string().min(1).max(200),
        reason,
        affectedScope: wireScope,
        evidenceRefs: wireEvidenceRefs,
      }),
    }),
    z.object({
      operation: z.literal('CloseProcedureCase'),
      payload: z.discriminatedUnion('closure', [
        z.object({
          caseId,
          expectedCaseRevision,
          closure: z.enum(['REFERRED', 'CLOSED_UNRESOLVED']),
          decisionId: id.nullable(),
          noticeIds: z.array(id).max(1000),
          applicationBarrierId: id.nullable(),
          reason,
          handover: caseHandover,
        }),
        z.object({
          caseId,
          expectedCaseRevision,
          closure: z.enum(['RESOLVED', 'WITHDRAWAL_ACCEPTED', 'INADMISSIBLE']),
          decisionId: id,
          noticeIds: z.array(id).min(1).max(1000),
          applicationBarrierId: id,
          reason,
        }),
      ]),
    }),
  ]),
);
export const procedureRequest = z.object({
  commandId: id,
  expiresAt: timestamp,
  targetId: id,
  action: procedureAction,
});
export type ProcedureView = z.infer<typeof procedureView>;
export type ProcedureRequest = z.infer<typeof procedureRequest>;
