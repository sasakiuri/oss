// SPDX-License-Identifier: Apache-2.0
// @ts-check
// What each procedure function permits. The names are the operations of a procedure official as listed in an
// appointment's eligibleFunctions, and ReadCase for reading a case.

const hearing = ['PANEL', 'INDIVIDUAL'];
const anyMethod = ['PANEL', 'INDIVIDUAL', 'EXTERNAL_RECORD_ONLY'];

/**
 * @typedef {object} AppealReview The review an appeal case is under (procedure-context.mjs).
 * @property {any} current
 * @property {boolean} finalityReview
 * @property {boolean} ordinaryAdmission
 * @property {boolean} appealMerits
 */
/**
 * @typedef {object} ProcedureFunction
 * @property {string[]} [methods] The policy methods under which the function is available. Default: panels and
 *   individual decisions.
 * @property {true | ((review: AppealReview) => boolean)} [appeal] On an appeal case: `true` when the function is
 *   available whatever the review, or whether it is available under the review. Default: during a finality
 *   review, an ordinary admission or the appeal merits.
 * @property {'records' | 'case'} [reads] An appointment with this function may read the case's procedure records
 *   (`records`) or only the case itself (`case`).
 */

/** @type {Readonly<Record<string, ProcedureFunction>>} */
export const procedureFunctions = Object.freeze({
  ReadCase: { methods: anyMethod, appeal: true },
  RouteCase: { methods: anyMethod, appeal: true, reads: 'records' },
  LinkCases: { methods: anyMethod, appeal: true, reads: 'case' },
  ReferToExternalAuthority: { methods: anyMethod, appeal: () => false, reads: 'case' },
  CloseProcedureCase: {
    methods: anyMethod,
    // An appeal closes on its finality ruling, or on the merits panel's ruling once that is decided.
    appeal: ({ finalityReview, appealMerits, current }) =>
      (finalityReview && current.admissibility === 'INADMISSIBLE') || (appealMerits && current.lifecycle === 'DECIDED'),
    reads: 'case',
  },
  RecordConflictDeclaration: { methods: anyMethod, appeal: true, reads: 'records' },
  ResolveConflictDeclaration: { methods: anyMethod, appeal: true, reads: 'records' },
  FreezeCaseRecord: { reads: 'records' },
  ConstitutePanel: { methods: ['PANEL'], reads: 'records' },
  ReplacePanelMember: { methods: ['PANEL'], reads: 'records' },
  DraftDecision: { reads: 'records' },
  VerifyExternalDecision: {
    appeal: ({ finalityReview, ordinaryAdmission, appealMerits }) =>
      finalityReview && !ordinaryAdmission && !appealMerits,
    reads: 'records',
  },
  OpenDeliberation: { reads: 'records' },
  RecordBallot: { methods: ['PANEL'], reads: 'records' },
  CloseBallot: { methods: ['PANEL'], reads: 'records' },
  RecordCastingVote: { methods: ['PANEL'], reads: 'records' },
  IssueDecision: { reads: 'records' },
  RecordDecisionApplication: { reads: 'records' },
  ConfirmDecisionApplication: { reads: 'records' },
});

/**
 * Whether `operation` (a function name, or null for a record read) is available under a policy method.
 * @param {string | null} operation
 * @param {string} method
 */
export function availableUnder(operation, method) {
  return (procedureFunctions[operation ?? '']?.methods ?? hearing).includes(method);
}

/**
 * Whether `operation` is available on an appeal case under its review. Record reads (null) always are.
 * @param {string | null} operation
 * @param {AppealReview} review
 */
export function availableOnAppeal(operation, review) {
  if (!operation) return true;
  const rule = procedureFunctions[operation]?.appeal;
  if (rule === true) return true;
  if (rule) return rule(review);
  return review.finalityReview || review.ordinaryAdmission || review.appealMerits;
}

/**
 * The functions that let an appointee read a case's procedure records (`records`) or the case alone (`case`).
 * @param {'records' | 'case'} reads
 */
export function readingFunctions(reads) {
  return Object.keys(procedureFunctions).filter((name) => procedureFunctions[name].reads === reads);
}
