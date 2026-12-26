// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The paper extensions of a manual outcome: papers an effect of kind MANUAL_OUTCOME_ONLY carries in its payload,
// such as a roster change or a timetable review, with what each needs when a proposal is drafted, the decision is
// issued and its application is recorded and confirmed.
import { ApiError, requireValue } from '../../wire.mjs';
import { checkSelectionWithdrawal, withdrawalBasisCurrent } from '../archive/archive-selection-withdrawal.mjs';
import { readEntryCategoryCorrection } from '../cases/entry-category-correction.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';

import { checkOfficeCopyDelivery, officeCopyInspectionTime } from './office-copy-delivery.mjs';
import { checkOfficeHallBookings, checkOfficeHallRelease } from './office-hall-return.mjs';
import { checkOfficeRosterRuling, checkRosterIssue, recordRosterDisposition } from './office-roster-ruling.mjs';
import { checkOfficeTimetableReview } from './office-timetable-review.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

/**
 * A proposal being drafted or verified, as the draft checks of the papers read it.
 * @typedef {object} PaperDraft
 * @property {DeliberationStore} store
 * @property {string} w
 * @property {any} actor
 * @property {any} current The case.
 * @property {any} proposal
 * @property {any} ctx The checked context of the command (procedure-context.mjs): its routed policy is `ctx.policy`.
 * @property {any} policy The policy the decision is issued under: the routed policy, or for an external decision
 *   the policy its review names.
 * @property {any} bundle
 * @property {any} manifest
 * @property {any} external The verified external decision, or null.
 */

/**
 * Only optional fields carry papers. Accepted withdrawals are checked separately by case-disposition.
 * @typedef {Extract<import('@sasakiuri/saika-protocol/v3').DecisionEffect, { kind: 'MANUAL_OUTCOME_ONLY' }>['payload']} ManualPayload
 * @typedef {Exclude<{ [K in keyof ManualPayload]-?: {} extends Pick<ManualPayload, K> ? K : never }[keyof ManualPayload], 'acceptedWithdrawal'>} PaperKey
 * @typedef {{ [K in PaperKey]: PaperExtension<K> }[PaperKey]} Paper
 */

/**
 * @template {PaperKey} K
 * @typedef {object} PaperExtension
 * @property {K} key The payload field of the paper.
 * @property {boolean} [exclusive] An effect carries at most one exclusive paper: the draft check of each refuses the
 *   others (`excluded`) with its own refusal.
 * @property {(draft: PaperDraft) => void} [refuseExternal] Refuses an externally verified decision that the paper's
 *   rule or the paper itself needs to be issued here. These refusals come before every draft check.
 * @property {(draft: PaperDraft, excluded: string[]) => void} [draft] The draft check.
 * @property {(store: DeliberationStore, w: string, proposal: any) => void} [beforeIssue] Checked when a native
 *   decision is issued, before its targets are checked.
 * @property {(store: DeliberationStore, w: string, issue: any, excluded: string[]) => void} [issue] Checked or
 *   recorded when the decision is issued, before it is recorded.
 * @property {(store: DeliberationStore, proposal: any, noticePin: any) => void} [noticePinned] Checked against the
 *   notice policy pinned for the issued decision.
 * @property {(application: any) => void} [beforeApplication] Checked before an application of the decision is
 *   recorded as applied or confirmed.
 * @property {(paper: NonNullable<ManualPayload[K]>, application: any) => void} [applied] What a receipt recording the effect as applied
 *   must show.
 * @property {string} [noticeCode] The paper is served on the parties: refuses an application recorded before every
 *   required recipient received the decision.
 * @property {(application: any, receiptIds: string[]) => void} [confirmed] Recorded when the application is confirmed.
 */

/** Requires a receipt to cite the filed paper `digest` among the given evidence kinds. */
function citesPaper(receipt, digest, kinds, code) {
  requireValue(
    receipt.evidenceRefs.some((ref) => kinds.includes(ref.kind) && ref.digest === digest),
    code,
  );
}

/**
 * The papers in the order their checks run, at every step. At most one exclusive paper is on an effect, and a hall
 * return only accompanies the schedule papers after it, so a receipt's papers are also checked in this order. The
 * timetable review entry drafts, refuses and issues both schedule papers: a postponement is the review of a
 * postponed run.
 * @satisfies {Paper[]}
 */
const paperChecks = [
  {
    key: 'selectionWithdrawal',
    exclusive: true,
    refuseExternal({ ctx, proposal }) {
      if (ctx.policy.selectionWithdrawalRule || proposal.effects.some((e) => e.payload.selectionWithdrawal))
        throw new ApiError(409, 'SELECTION_WITHDRAWAL_RULE_REQUIRED');
    },
    draft({ store, w, proposal, ctx, bundle }, excluded) {
      if (ctx.policy.selectionWithdrawalRule || proposal.effects.some((e) => e.payload.selectionWithdrawal))
        checkSelectionWithdrawal(
          store.db,
          store.blobs,
          w,
          proposal,
          ctx.policy,
          bundle,
          new Date(store.clock()).toISOString(),
          excluded,
        );
    },
    issue(store, w, { current, policy, bundle, decision, save }, excluded) {
      const { decisionId, proposal } = decision;
      if (!proposal.effects[0].payload.selectionWithdrawal) return;
      const checked = checkSelectionWithdrawal(
        store.db,
        store.blobs,
        w,
        proposal,
        policy,
        bundle,
        new Date(store.clock()).toISOString(),
        excluded,
      );
      save('selection-withdrawals', decisionId, 1, { ...checked.record, decisionId, caseId: current.caseId });
    },
    beforeApplication({ cmd, db, decision, confirming, get }) {
      if (
        decision.proposal.effects[0].payload.selectionWithdrawal &&
        (confirming || cmd.payload.receipt.status === 'APPLIED')
      ) {
        const check = get('selection-withdrawals', decision.decisionId);
        requireValue(
          withdrawalBasisCurrent(db, cmd.workspaceId, check),
          'SELECTION_WITHDRAWAL_STANDINGS_REVIEW_REQUIRED',
        );
      }
    },
    applied: (paper, { receipt }) =>
      citesPaper(receipt, paper.revisedListDigest, ['DOCUMENT'], 'SELECTION_WITHDRAWAL_REVISED_LIST_REQUIRED'),
    noticeCode: 'SELECTION_WITHDRAWAL_NOTICE_REQUIRED',
  },
  {
    key: 'entryCategoryCorrection',
    exclusive: true,
    refuseExternal({ ctx, proposal }) {
      if (ctx.policy.entryCategoryRule || proposal.effects.some((e) => e.payload.entryCategoryCorrection))
        throw new ApiError(409, 'ENTRY_CATEGORY_AUTHORITY_REQUIRED');
    },
    draft({ store, w, proposal, ctx }, excluded) {
      if (ctx.policy.entryCategoryRule || proposal.effects.some((e) => e.payload.entryCategoryCorrection))
        readEntryCategoryCorrection(store.db, store.blobs, w, proposal, ctx.policy, excluded);
    },
    applied: (paper, { receipt }) =>
      citesPaper(receipt, paper.revisedDigest, ['DOCUMENT'], 'ENTRY_CATEGORY_REVISED_PAPER_REQUIRED'),
    noticeCode: 'ENTRY_CATEGORY_NOTICE_REQUIRED',
  },
  {
    key: 'officeRosterChange',
    exclusive: true,
    draft: ({ store, actor, current, proposal, ctx, bundle, external }, excluded) =>
      checkOfficeRosterRuling(store.db, store.blobs, actor, current, proposal, ctx.policy, bundle, external, excluded),
    beforeIssue: (store, w, proposal) => checkRosterIssue(store.db, w, proposal),
    noticeCode: 'ROSTER_RULING_NOTICE_REQUIRED',
    confirmed: recordRosterDisposition,
  },
  {
    key: 'officeHallReturn',
    draft: ({ store, actor, current, proposal, ctx, external }) =>
      checkOfficeHallBookings(store.blobs, actor, current, proposal, ctx.policy, external),
    applied: (paper, { cmd, decision, effect, policy, receipt, verifyEvidence }) =>
      checkOfficeHallRelease(cmd.workspaceId, decision, effect, policy.officeHallReturnRule, receipt, verifyEvidence),
  },
  {
    key: 'officeTimetableReview',
    exclusive: true,
    refuseExternal({ ctx }) {
      requireValue(!ctx.policy.officePostponementRule, 'OFFICE_POSTPONEMENT_RULE_REQUIRED');
      requireValue(!ctx.policy.officeTimetableRule, 'OFFICE_TIMETABLE_RULE_REQUIRED');
    },
    // The check refuses a review and a postponement together itself.
    draft: ({ store, actor, current, proposal, policy, external }, excluded) =>
      checkOfficeTimetableReview(
        store.db,
        store.blobs,
        actor,
        current,
        proposal,
        policy,
        external,
        excluded.filter((key) => key !== 'officePostponement'),
      ),
    noticePinned(store, proposal, noticePin) {
      const reviewed = proposal.effects
        .map((effect) => effect.payload.officeTimetableReview ?? effect.payload.officePostponement)
        .find(Boolean);
      if (reviewed)
        requireValue(
          noticePin.recipientsKnown &&
            reviewed.affectedRecipientRefs.every((id) => noticePin.requiredRecipients.includes(id)),
          'OFFICE_TIMETABLE_RECIPIENTS_REQUIRED',
        );
    },
    noticeCode: 'OFFICE_TIMETABLE_NOTICE_REQUIRED',
  },
  {
    key: 'officePostponement',
    exclusive: true,
    applied: (paper, { receipt }) =>
      citesPaper(
        receipt,
        paper.revisedTimetableDigest,
        ['DOCUMENT', 'SIGNED_MINUTES'],
        'OFFICE_POSTPONEMENT_PAPER_REQUIRED',
      ),
    noticeCode: 'OFFICE_TIMETABLE_NOTICE_REQUIRED',
  },
  {
    key: 'officeCopyDelivery',
    exclusive: true,
    draft: ({ store, w, current, proposal, policy, manifest }, excluded) =>
      checkOfficeCopyDelivery(proposal, policy, manifest, store.clock(), excluded, store.db, w, current),
    noticePinned(store, proposal, noticePin) {
      const variation = proposal.effects[0].payload.officeCopyDelivery;
      if (!variation) return;
      requireValue(
        utcInstantKey(new Date(store.clock()).toISOString()) < utcInstantKey(variation.validUntil),
        'OFFICE_COPY_DELIVERY_CHANGE_INVALID',
      );
      if (variation.correction)
        requireValue(store.clock() <= Date.parse(variation.correction.dueAt), 'OFFICE_COPY_CORRECTION_OVERDUE');
      requireValue(
        noticePin.recipientsKnown && noticePin.policy.purpose === 'DECISION_SERVICE',
        'OFFICE_COPY_DELIVERY_NOTICE_REQUIRED',
      );
    },
    applied(change, { cmd, db, decision, observed, receipt }) {
      if (change.correction)
        requireValue(
          officeCopyInspectionTime(db, cmd.workspaceId, decision) <= observed,
          'OFFICE_COPY_CORRECTION_REQUIRED',
        );
      const appliedAt = utcInstantKey(receipt.manualReconciliation.observedAt);
      requireValue(
        utcInstantKey(change.validFrom) <= appliedAt && appliedAt < utcInstantKey(change.validUntil),
        'OFFICE_COPY_DELIVERY_OUTSIDE_PERIOD',
      );
    },
    noticeCode: 'OFFICE_COPY_DELIVERY_NOTICE_REQUIRED',
  },
];

/** Also require a check for every optional paper in the contract.
 * @type {PaperKey extends (typeof paperChecks)[number]['key'] ? Paper[] : never}
 */
const paperExtensions = paperChecks;

const exclusiveKeys = paperExtensions.filter((paper) => paper.exclusive).map((paper) => paper.key);
/** The exclusive papers other than `paper` itself. */
const othersThan = (paper) => exclusiveKeys.filter((key) => key !== paper.key);

/** Drafting: the refusals of an external decision, then each paper's draft check, in table order. */
export function checkDraftPapers(draft) {
  if (draft.external) for (const paper of paperExtensions) paper.refuseExternal?.(draft);
  for (const paper of paperExtensions) paper.draft?.(draft, othersThan(paper));
}

/** Issuing a native decision, before its targets are checked. */
export function checkPapersBeforeIssue(store, w, proposal) {
  for (const paper of paperExtensions) paper.beforeIssue?.(store, w, proposal);
}

/** Issuing a decision, before it is recorded. */
export function issuePapers(store, w, issue) {
  for (const paper of paperExtensions) paper.issue?.(store, w, issue, othersThan(paper));
}

/** Issuing a decision, against the notice policy pinned for it. */
export function checkPinnedPapers(store, proposal, noticePin) {
  for (const paper of paperExtensions) paper.noticePinned?.(store, proposal, noticePin);
}

/** Recording or confirming an application of a manual outcome, before the receipt is checked. */
export function checkPapersBeforeApplication(application) {
  for (const paper of paperExtensions) paper.beforeApplication?.(application);
}

/**
 * Recording a manual outcome's effect as applied at `observed`: what the receipt shows for each paper on the effect,
 * then, if a paper on it is served on the parties, that every required recipient had received the decision.
 */
export function checkAppliedPapers(application, served) {
  const { effect } = application;
  const papers = paperExtensions.filter(({ key }) => effect.payload[key]);
  for (const { key, applied } of papers) applied?.(effect.payload[key], application);
  const notice = papers.find((paper) => paper.noticeCode);
  if (notice) requireValue(served(), notice.noticeCode);
}

/** Confirming the application of a manual outcome. */
export function confirmPapers(application, receiptIds) {
  for (const paper of paperExtensions) paper.confirmed?.(application, receiptIds);
}
