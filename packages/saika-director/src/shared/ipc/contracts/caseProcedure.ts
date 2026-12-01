// SPDX-License-Identifier: MIT
import { z } from 'zod';
import { caseHandover, deskReceipt, receiptDeskId as id } from './receiptDesk.contract';

const routingPin = z.object({
  policyRevision: deskReceipt.shape.caseRevision,
  manifestDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
});
export const procedureView = deskReceipt.extend({
  decisionHeadId: id.nullable(),
  deskActions: z.object({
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
        finalityRuleRefs: z.array(z.object({ edition: z.string(), clause: z.string() })),
      })
      .optional(),
    routePolicyIds: z.array(id),
    latestTranslationCorrectionId: id.optional(),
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
    canCloseResolved: z.boolean().optional(),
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
        closure: z.literal('RESOLVED'),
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
