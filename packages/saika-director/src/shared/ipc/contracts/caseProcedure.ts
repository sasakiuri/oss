// SPDX-License-Identifier: MIT
import { z } from 'zod';
import { acceptedCaseWithdrawal, caseHandover, deskReceipt, receiptDeskId as id } from './receiptDesk.contract';

const routingPin = z.object({
  policyRevision: deskReceipt.shape.caseRevision,
  manifestDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
});
const ruleClauses = z.array(z.object({ edition: z.string(), clause: z.string() }));
const noticeState = z.enum(['PENDING', 'PARTIALLY_RECEIVED', 'RECIPIENTS_CONFIRMED', 'RECIPIENT_REVIEW_REQUIRED']);
const appealSource = z.object({
  caseId: id,
  receiptNumber: id,
  deadlinePolicy: z
    .object({
      policyId: id,
      trigger: z.enum([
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
      durationSeconds: deskReceipt.shape.caseRevision.nullable(),
      fixedAt: deskReceipt.shape.enteredAt.nullable(),
      boundary: z.enum(['INCLUSIVE', 'EXCLUSIVE', 'OFFICIAL_REVIEW']),
      ruleRefs: ruleClauses,
    })
    .nullable(),
  service: z
    .object({
      statusRevision: deskReceipt.shape.caseRevision,
      noticeState: noticeState.nullable(),
      noticeIds: z.array(id).max(1000),
    })
    .nullable(),
});
export const appealNotice = z.object({
  noticeId: id,
  caseId: id,
  decisionId: id,
  channel: z.string(),
  purpose: z.string(),
  recipientRefs: z.array(id),
  servedContentDigest: routingPin.shape.manifestDigest,
  fact: deskReceipt.shape.received,
  service: z
    .object({
      event: z.enum(['DISPATCHED', 'RECEIVED', 'REFUSED', 'UNDELIVERABLE']),
      decisionRevision: deskReceipt.shape.caseRevision,
      sourceNoticeId: id.nullable(),
      copyVerificationRefs: deskReceipt.shape.evidenceRefs,
      copyCorrection: z
        .object({
          originalNoticeId: id,
          authorityPolicyId: id,
          policyRevision: deskReceipt.shape.caseRevision,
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
      recordedAt: deskReceipt.shape.enteredAt,
      recordedByPersonId: id,
      deadlineReview: z.enum(['NOT_APPLICABLE', 'OFFICIAL_REVIEW_REQUIRED', 'NO_TRIGGER_FROM_DISPATCH']),
    })
    .optional(),
});
export const procedureView = deskReceipt.extend({
  decisionHeadId: id.nullable(),
  referral: deskReceipt.shape.referral
    .unwrap()
    .extend({ evidenceRefs: deskReceipt.shape.evidenceRefs.optional() })
    .optional(),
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
        state: z.enum([
          'SCHEDULED',
          'AWAITING_NOTICE',
          'WITHIN_APPROVED_PERIOD',
          'EXPIRED',
          'REVIEW_REQUIRED',
          'CORRECTION_REQUIRED',
          'CORRECTION_OVERDUE',
        ]),
        change: z.object({
          fromDesk: z.string(),
          toDesk: z.string(),
          validFrom: deskReceipt.shape.enteredAt,
          validUntil: deskReceipt.shape.enteredAt,
          impact: z.string(),
          recheckCondition: z.string(),
          correction: z
            .object({
              findingDigest: routingPin.shape.manifestDigest,
              workOrderCaseId: id,
              responsiblePersonId: id,
              dueAt: deskReceipt.shape.enteredAt,
            })
            .optional(),
          ruleRef: z.object({ edition: z.string(), clause: z.string() }),
          changeDigest: routingPin.shape.manifestDigest,
        }),
      })
      .optional(),
    entryApplicationReview: z
      .object({ pendingEntryIds: z.array(id).max(1000), changedEntryIds: z.array(id).max(1000) })
      .optional(),
    decisionEffectStatus: z
      .enum(['PENDING', 'PARTIALLY_APPLIED', 'APPLIED', 'MANUAL_RECONCILIATION_REQUIRED'])
      .optional(),
    appealReview: z
      .object({
        decisionId: id,
        decisionRevision: deskReceipt.shape.caseRevision,
        issuedManifestDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
        appealPolicyId: id,
        admissibilityAuthorityPolicyId: id,
        ordinaryAppealAllowed: z.boolean(),
        automaticStay: z.enum(['NONE', 'RULE_DEFINED_SCOPE']).optional(),
        standing: z
          .array(z.enum(['ATHLETE', 'TEAM_REPRESENTATIVE', 'OTHER_RULE_AUTHORIZED']))
          .min(1)
          .max(8)
          .optional(),
        correctionAuthority: z
          .object({
            policyId: id,
            policyRevision: deskReceipt.shape.caseRevision,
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
const expectedCaseRevision = deskReceipt.shape.caseRevision;
export const caseRelations = ['SAME_INCIDENT', 'RELATED_EFFECTS', 'APPEAL_OF', 'JURISDICTION_CONFLICT'] as const;
export const procedureAction = z.discriminatedUnion('operation', [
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
      affectedScope: deskReceipt.shape.scope,
      evidenceRefs: deskReceipt.shape.evidenceRefs,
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
]);
export const procedureRequest = z.object({
  commandId: id,
  expiresAt: z.iso.datetime(),
  targetId: id,
  action: procedureAction,
});
export type ProcedureView = z.infer<typeof procedureView>;
export type ProcedureRequest = z.infer<typeof procedureRequest>;
