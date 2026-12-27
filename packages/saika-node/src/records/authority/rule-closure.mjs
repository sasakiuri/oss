// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import {
  citesAdoptedRule,
  containsScope,
  isAdoptedRuleRef,
  manifestPoliciesMatch,
  policyCitations,
  procedurePolicyGroups,
} from '../../procedure-validation.mjs';
import { ApiError } from '../../wire.mjs';

/**
 * @typedef {import('@sasakiuri/saika-protocol/v3').EventRuleManifest} Manifest
 * @typedef {import('@sasakiuri/saika-protocol/v3').ProcedureBundle} Bundle
 * @typedef {import('@sasakiuri/saika-protocol/v3').RuleRef} RuleRef
 * @typedef {import('@sasakiuri/saika-protocol/v3').AuthorityPolicy} AuthorityPolicy
 * @typedef {Extract<keyof AuthorityPolicy, `${string}Rule`>} RuleField
 * @typedef {{ manifest: Manifest, bundle: Bundle }} Edition
 */

/**
 * @template {RuleField} [Field=RuleField]
 * @typedef {{ [K in Field]: { field: K, code: string, valid: (policy: AuthorityPolicy, rule: NonNullable<AuthorityPolicy[K]>, edition: Edition) => boolean } }[Field]} AuthorityRule
 */

export function requireVerified(condition, code = 'RULE_REFERENCES_INCOMPLETE') {
  if (!condition) throw new ApiError(409, code);
}

/**
 * Different clauses can cite the same document. Its edition, applicability and bytes must agree.
 * @param {RuleRef} source
 * @param {RuleRef} ref
 */
function sameEdition(source, ref) {
  return (
    source.documentDigest === ref.documentDigest &&
    source.edition === ref.edition &&
    source.applicabilityId === ref.applicabilityId
  );
}

/**
 * The edition adopts each document once, with its adoption evidence.
 * @param {Manifest} manifest
 * @param {readonly AuthorityPolicy[]} policies
 * @param {Bundle} bundle
 */
function checkAdoptedDocuments(manifest, policies, bundle) {
  requireVerified(manifestPoliciesMatch(manifest, policies));
  requireVerified(containsScope(bundle.scope, manifest.scope));
  /** @type {Map<string, RuleRef>} */
  const adopted = new Map();
  for (const ref of manifest.documents) {
    requireVerified(ref.verification === 'EVENT_ADOPTED');
    const old = adopted.get(ref.documentId);
    requireVerified(!old || sameEdition(old, ref));
    adopted.set(ref.documentId, ref);
  }
  const editions = new Set(manifest.adoptionEvidence?.map((item) => item.documentId));
  requireVerified(
    editions.size === adopted.size &&
      editions.size === manifest.adoptionEvidence?.length &&
      [...editions].every((id) => adopted.has(id)),
  );
  return adopted;
}

/**
 * Every rule an authority policy or procedure cites is an adopted document of the edition.
 * @param {ReadonlyMap<string, RuleRef>} adopted
 * @param {readonly AuthorityPolicy[]} policies
 * @param {Bundle} bundle
 */
function checkCitedRules(adopted, policies, bundle) {
  const ruleRefs = [...policies, ...procedurePolicyGroups(bundle).flat()].flatMap(policyCitations);
  for (const ref of ruleRefs) {
    const source = adopted.get(ref.documentId);
    requireVerified(source && sameEdition(source, ref));
  }
}

/**
 * @param {Manifest} manifest
 * @param {Bundle} bundle
 */
function checkPublicationPolicies(manifest, bundle) {
  for (const policy of bundle.publicationPolicies) {
    if ('postingNoticePolicyId' in policy && policy.postingNoticePolicyId) {
      const notice = bundle.noticePolicies.find((p) => p.policyId === policy.postingNoticePolicyId);
      const deadline = bundle.deadlinePolicies.find((p) => p.policyId === notice?.deadlinePolicyId);
      requireVerified(
        policy.purpose === 'PRELIMINARY_RESULTS' &&
          notice?.purpose === 'OFFICIAL_POSTING' &&
          deadline?.trigger === 'OFFICIAL_POSTING' &&
          [...notice.ruleRefs, ...deadline.ruleRefs].every((r) => isAdoptedRuleRef(manifest, r)),
        'POSTING_POLICY_UNRESOLVED',
      );
    }
    if ('archivedSelection' in policy && policy.archivedSelection) {
      const openingRules = policy.archivedSelection.openingScoreRules ?? [];
      requireVerified(
        policy.purpose === 'FINAL_RESULTS' &&
          new Set(openingRules.map((rule) => rule.roundId)).size === openingRules.length &&
          openingRules.every((rule) => policy.ruleRefs.some((ref) => isDeepStrictEqual(ref, rule.ruleRef))) &&
          policy.ruleRefs.some((ref) => isDeepStrictEqual(ref, policy.archivedSelection.ruleRef)),
        'SELECTION_RULE_NOT_ADOPTED',
      );
    }
    requireVerified(
      policy.ruleRefs.every((ref) => isAdoptedRuleRef(manifest, ref)),
      'PUBLICATION_RULE_NOT_ADOPTED',
    );
  }
}

/**
 * Fee and report policies stay within the bundle and cite adopted clauses. Reports name a known deadline.
 * @param {Bundle} bundle
 * @param {ReadonlySet<string>} deadlines
 */
function checkFeeAndReportPolicies(bundle, deadlines) {
  for (const fee of bundle.feePolicies ?? [])
    requireVerified(
      containsScope(bundle.scope, fee.scope) &&
        [...fee.ruleRefs, ...fee.waiverRuleRefs].every(
          (ref) => ref.verification === 'EVENT_ADOPTED' && ref.clause.trim(),
        ),
    );
  for (const report of bundle.reportPolicies ?? [])
    requireVerified(
      containsScope(bundle.scope, report.scope) &&
        (report.deadlinePolicyId === null || deadlines.has(report.deadlinePolicyId)) &&
        report.ruleRefs.every((ref) => ref.verification === 'EVENT_ADOPTED' && ref.clause.trim()),
    );
}

/** @param {AuthorityPolicy} policy */
const individualOrPanel = (policy) => ['INDIVIDUAL', 'PANEL'].includes(policy.method);
/** @param {AuthorityPolicy} policy */
const manualOutcome = (policy) => policy.permittedEffectKinds.includes('MANUAL_OUTCOME_ONLY');
/**
 * The policy's notice serves its decision on the recipients, or with `reporter` on the reporter.
 * @param {Bundle} bundle
 * @param {AuthorityPolicy} policy
 */
const servesDecision = (bundle, policy, reporter = false) =>
  bundle.noticePolicies.some(
    (n) =>
      n.policyId === policy.noticePolicyId &&
      n.purpose === 'DECISION_SERVICE' &&
      (reporter ? n.recipientSources?.includes('REPORTER') : n.recipientSources?.length),
  );

/**
 * The optional rules an authority policy can carry, in the order they are checked. Each must be an adopted rule the
 * policy cites (`citesAdoptedRule`), on a policy of the kind and method the procedure needs.
 * @satisfies {AuthorityRule[]}
 */
const ruleChecks = [
  {
    field: 'caseWithdrawalRule',
    code: 'WITHDRAWAL_RULE_NOT_ADOPTED',
    valid: (policy, rule, { manifest }) => manualOutcome(policy) && citesAdoptedRule(manifest, policy, rule.ruleRef),
  },
  {
    field: 'partyHearingRule',
    code: 'PARTY_HEARING_RULE_NOT_ADOPTED',
    valid: (policy, rule, { manifest }) =>
      individualOrPanel(policy) && citesAdoptedRule(manifest, policy, rule.ruleRef),
  },
  {
    field: 'publicExtractRule',
    code: 'PUBLIC_EXTRACT_NOT_AUTHORIZED',
    valid: (policy, rule, { manifest }) => citesAdoptedRule(manifest, policy, rule),
  },
  {
    field: 'officeTimetableRule',
    code: 'OFFICE_TIMETABLE_RULE_REQUIRED',
    valid: (policy, rule, { manifest, bundle }) =>
      policy.decisionKind === 'SCHEDULE_VARIATION' &&
      individualOrPanel(policy) &&
      manualOutcome(policy) &&
      citesAdoptedRule(manifest, policy, rule.ruleRef) &&
      servesDecision(bundle, policy, true),
  },
  {
    field: 'selectionWithdrawalRule',
    code: 'SELECTION_WITHDRAWAL_RULE_REQUIRED',
    valid: (policy, rule, { manifest, bundle }) => {
      const deadline = bundle.deadlinePolicies.find((p) => p.policyId === rule.deadlinePolicyId);
      return (
        policy.decisionKind === 'ELIGIBILITY' &&
        individualOrPanel(policy) &&
        containsScope(policy.scope, {
          meetId: manifest.scope.meetId,
          coverage: 'ROUNDS',
          eventIds: [rule.eventId],
          roundIds: [rule.roundId],
          cellIds: [],
          attemptIds: [],
        }) &&
        manualOutcome(policy) &&
        citesAdoptedRule(manifest, policy, rule.ruleRef) &&
        deadline?.trigger === 'FIXED_TIME' &&
        deadline.ruleRefs.every((r) => isAdoptedRuleRef(manifest, r)) &&
        bundle.publicationPolicies.some((p) => p.purpose === 'FINAL_RESULTS' && p.archivedSelection) &&
        servesDecision(bundle, policy, true)
      );
    },
  },
  {
    field: 'entryCategoryRule',
    code: 'ENTRY_CATEGORY_AUTHORITY_REQUIRED',
    valid: (policy, rule, { manifest, bundle }) =>
      policy.decisionKind === 'ELIGIBILITY' &&
      individualOrPanel(policy) &&
      manualOutcome(policy) &&
      citesAdoptedRule(manifest, policy, rule) &&
      servesDecision(bundle, policy),
  },
  {
    field: 'officeRosterRule',
    code: 'ROSTER_RULING_AUTHORITY_REQUIRED',
    valid: (policy, rule, { manifest, bundle }) => {
      const deadline = bundle.deadlinePolicies.find((p) => p.policyId === rule.deadlinePolicyId);
      return (
        policy.decisionKind === 'ELIGIBILITY' &&
        individualOrPanel(policy) &&
        manualOutcome(policy) &&
        citesAdoptedRule(manifest, policy, rule.ruleRef) &&
        deadline?.trigger === 'FIXED_TIME' &&
        deadline.ruleRefs.every((r) => isAdoptedRuleRef(manifest, r)) &&
        servesDecision(bundle, policy)
      );
    },
  },
  {
    field: 'officeHallReturnRule',
    code: 'OFFICE_HALL_RETURN_RULE_REQUIRED',
    valid: (policy, rule, { manifest }) =>
      policy.decisionKind === 'SCHEDULE_VARIATION' &&
      individualOrPanel(policy) &&
      manualOutcome(policy) &&
      citesAdoptedRule(manifest, policy, rule.ruleRef),
  },
  {
    field: 'officePostponementRule',
    code: 'OFFICE_POSTPONEMENT_RULE_REQUIRED',
    valid: (policy, rule, { manifest, bundle }) =>
      policy.decisionKind === 'SCHEDULE_VARIATION' &&
      individualOrPanel(policy) &&
      policy.requiredConsultationRoles.length &&
      manualOutcome(policy) &&
      citesAdoptedRule(manifest, policy, rule) &&
      servesDecision(bundle, policy, true),
  },
  {
    field: 'officeCopyDeliveryRule',
    code: 'OFFICE_COPY_DELIVERY_NOT_AUTHORIZED',
    valid: (policy, rule, { manifest, bundle }) =>
      manualOutcome(policy) && citesAdoptedRule(manifest, policy, rule) && servesDecision(bundle, policy),
  },
];

/** @type {RuleField extends (typeof ruleChecks)[number]['field'] ? AuthorityRule[] : never} */
const authorityRules = ruleChecks;

/**
 * Keep the validator paired with the type of its own rule, including when iterating the whole list.
 * @template {RuleField} Field
 * @param {AuthorityRule<Field>} check
 * @param {AuthorityPolicy} policy
 * @param {Edition} edition
 */
function checkOptionalRule(check, policy, edition) {
  const rule = policy[check.field];
  if (rule) requireVerified(check.valid(policy, rule, edition), check.code);
}

/**
 * Each authority policy stays within the edition, its optional rules hold, and it names a notice and appeal policy.
 * @param {Manifest} manifest
 * @param {readonly AuthorityPolicy[]} policies
 * @param {Bundle} bundle
 */
function checkAuthorityPolicies(manifest, policies, bundle) {
  const edition = { manifest, bundle };
  for (const policy of policies) {
    requireVerified(containsScope(manifest.scope, policy.scope));
    for (const check of authorityRules) checkOptionalRule(check, policy, edition);
    requireVerified(bundle.noticePolicies.some((item) => item.policyId === policy.noticePolicyId));
    requireVerified(
      bundle.appealPolicies.some(
        (item) => item.policyId === policy.appealPolicyId && containsScope(item.scope, policy.scope),
      ),
    );
  }
}

/**
 * @param {Manifest} manifest
 * @param {readonly AuthorityPolicy[]} policies
 * @param {Bundle} bundle
 * @param {ReadonlySet<string>} deadlines
 */
function checkAppealPolicies(manifest, policies, bundle, deadlines) {
  for (const procedure of [...bundle.appealPolicies, ...bundle.noticePolicies]) {
    requireVerified(procedure.deadlinePolicyId === null || deadlines.has(procedure.deadlinePolicyId));
  }
  const fees = bundle.feePolicies ?? [];
  for (const appeal of bundle.appealPolicies) {
    requireVerified(containsScope(bundle.scope, appeal.scope));
    requireVerified(appeal.ordinaryAppealAllowed === (appeal.meritsAuthorityPolicyId !== null));
    if (appeal.remandRule) {
      const rule = appeal.remandRule;
      const merits = policies.find((p) => p.policyId === appeal.meritsAuthorityPolicyId);
      const rehearing = policies.find((p) => p.policyId === rule.rehearingPolicyId);
      requireVerified(
        appeal.ordinaryAppealAllowed &&
          merits?.decisionKind === 'APPEAL' &&
          merits.method === 'PANEL' &&
          merits.permittedEffectKinds.includes('SET_APPEAL_DISPOSITION') &&
          citesAdoptedRule(manifest, merits, rule.ruleRef) &&
          rehearing?.method === 'PANEL' &&
          rehearing.permittedEffectKinds.includes('MANUAL_OUTCOME_ONLY') &&
          containsScope(rehearing.scope, appeal.scope),
        'APPEAL_REMAND_RULE_REQUIRED',
      );
    }
    if (appeal.reconsiderationAuthorityPolicyId) {
      requireVerified(
        policies.some(
          (policy) =>
            policy.policyId === appeal.reconsiderationAuthorityPolicyId &&
            policy.decisionKind === 'RECONSIDERATION' &&
            policy.permittedEffectKinds.includes('AUTHORIZE_RECONSIDERATION') &&
            containsScope(policy.scope, appeal.scope),
        ),
      );
    }
    for (const id of [
      appeal.admissibilityAuthorityPolicyId,
      appeal.meritsAuthorityPolicyId,
      appeal.correctionAuthorityPolicyId,
    ]) {
      requireVerified(
        id === null || policies.some((policy) => policy.policyId === id && containsScope(policy.scope, appeal.scope)),
      );
    }
    // A stay requires its own verified scope instrument.
    requireVerified(
      appeal.automaticStay === 'NONE' &&
        (appeal.stayScopePolicyId === null ||
          policies.some(
            (policy) =>
              policy.policyId === appeal.stayScopePolicyId &&
              policy.decisionKind === 'OTHER' &&
              ['PANEL', 'INDIVIDUAL'].includes(policy.method) &&
              policy.permittedEffectKinds.length === 1 &&
              policy.permittedEffectKinds[0] === 'SET_STAY' &&
              containsScope(policy.scope, appeal.scope) &&
              policy.ruleRefs.length &&
              policy.ruleRefs.every((ref) => isAdoptedRuleRef(manifest, ref)),
          )) &&
        (appeal.feePolicyRef === null ||
          fees.some(
            (fee) =>
              fee.policyId === appeal.feePolicyRef &&
              fee.caseKind === 'APPEAL' &&
              containsScope(fee.scope, appeal.scope),
          )),
    );
  }
}

/**
 * Check the references of an edition after its policy pins and bundle have been read.
 * Verification reports the first failing rule, so the order of these checks is part of the contract.
 * @param {Manifest} manifest
 * @param {readonly AuthorityPolicy[]} policies
 * @param {Bundle} bundle
 */
export function checkRuleClosure(manifest, policies, bundle) {
  checkCitedRules(checkAdoptedDocuments(manifest, policies, bundle), policies, bundle);
  checkPublicationPolicies(manifest, bundle);
  const deadlines = new Set(bundle.deadlinePolicies.map((item) => item.policyId));
  checkFeeAndReportPolicies(bundle, deadlines);
  checkAuthorityPolicies(manifest, policies, bundle);
  checkAppealPolicies(manifest, policies, bundle, deadlines);
}
