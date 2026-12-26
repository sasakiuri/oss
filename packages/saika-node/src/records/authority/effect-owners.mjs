// SPDX-License-Identifier: Apache-2.0
// @ts-check

/**
 * Decision effects applied to a target owned by a registered Node, keyed by effect kind. A procedure official's
 * grant may carry one owner binding `{ nodeId, epoch }` per kind in `field`; enrollment refuses a binding for
 * another Node or epoch, and request authentication refuses a malformed one with `invalidCode`. The order is the
 * order in which grant terms are checked and stored.
 * @type {Readonly<Record<string, { field: string, invalidCode: string }>>}
 */
export const effectOwnerBindings = Object.freeze({
  REFERRAL_ONLY: { field: 'referralOwner', invalidCode: 'INVALID_REFERRAL_OWNER_BINDING' },
  SET_APPEAL_DISPOSITION: { field: 'appealDispositionOwner', invalidCode: 'INVALID_APPEAL_DISPOSITION_OWNER_BINDING' },
  SET_ADMISSIBILITY: { field: 'admissibilityOwner', invalidCode: 'INVALID_ADMISSIBILITY_OWNER_BINDING' },
  SET_STAY: { field: 'stayOwner', invalidCode: 'INVALID_STAY_OWNER_BINDING' },
  AUTHORIZE_RECONSIDERATION: {
    field: 'reconsiderationOwner',
    invalidCode: 'INVALID_RECONSIDERATION_OWNER_BINDING',
  },
  MANUAL_OUTCOME_ONLY: { field: 'manualOutcomeOwner', invalidCode: 'INVALID_MANUAL_OWNER_BINDING' },
  AUTHORIZE_TIME_RELIEF: { field: 'exhibitionClockOwner', invalidCode: 'INVALID_EXHIBITION_CLOCK_OWNER' },
});
