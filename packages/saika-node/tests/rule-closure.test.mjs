// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Closure of an adopted rule edition: ConfirmRuleManifest accepts the optional procedure rules of authority policies,
// an appeal remand and a final selection only on adopted clauses their policies cite, and names the first failing
// check when several fail.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { checkRuleClosure } from '../src/records/authority/rule-closure.mjs';
import { problem, validateRecord } from '../src/wire.mjs';

import { procedureOffice } from './support/procedure-office.mjs';

/** The HTTP status and problem code with which the office refuses to confirm the rule edition. */
function adoptionRefusal(office, policies, procedures) {
  try {
    office.adopt(policies, procedures);
  } catch (error) {
    const { status, body } = problem(error);
    return { status, code: body.code };
  }
  assert.fail('The rule edition was confirmed');
}

/**
 * Procedures every optional rule can rely on: a fixed deadline on the adopted document and a final result list
 * with an archived selection on a cited clause. A refused confirmation leaves the edition at revision 0, so one
 * office can try several bundles before the one it confirms.
 */
function closureProcedures(office) {
  const selectionClause = office.clause('Final selection');
  const deadline = {
    policyId: randomUUID(),
    trigger: 'FIXED_TIME',
    durationSeconds: null,
    fixedAt: new Date(Date.now() + 3600000).toISOString(),
    boundary: 'INCLUSIVE',
    ruleRefs: [office.doc],
    lateReceiptHandling: 'RECORD_THEN_ADMISSIBILITY_REVIEW',
  };
  return {
    deadline,
    procedures: {
      deadlinePolicies: [deadline],
      publicationPolicies: [finalResults([selectionClause], selectionClause)],
    },
  };
}

/** A final result list citing `ruleRefs`, which with `selectionClause` selects by issued rank under that clause. */
function finalResults(ruleRefs, selectionClause = undefined) {
  return {
    policyId: randomUUID(),
    purpose: 'FINAL_RESULTS',
    requiredOfficialRoles: ['RTS_JURY'],
    allowAnnotatedUnresolvedProtests: false,
    requireNoUninterpretedInput: true,
    requireReceiptCoverage: true,
    requireAllRelatedDecisionEffectsApplied: true,
    ruleRefs,
    ...(selectionClause && {
      archivedSelection: { method: 'FIXED_PLACES_BY_ISSUED_RANK', places: 2, ruleRef: selectionClause },
    }),
  };
}

/**
 * @typedef {import('@sasakiuri/saika-protocol/v3').AuthorityPolicy} Authority
 * @typedef {import('../src/rule-manifest.mjs').RuleField} Field
 * @typedef {{ [K in Field]: { field: K, code: string, policy?: Partial<Authority>, rule: (ref: import('@sasakiuri/saika-protocol/v3').RuleRef, deadline: { policyId: string }) => NonNullable<Authority[K]> } }[Field]} RuleCase
 */

/**
 * The optional rules of an authority policy, in the order the edition checks them. `rule` builds the rule on an
 * adopted clause; `policy` holds the other policy fields the rule needs (the office's default policy is an
 * individual decision with a manual outcome, served on the reporter).
 * @satisfies {RuleCase[]}
 */
const examples = [
  {
    field: 'caseWithdrawalRule',
    code: 'WITHDRAWAL_RULE_NOT_ADOPTED',
    rule: (ruleRef) => ({ ruleRef, parties: ['REPORTER'] }),
  },
  {
    field: 'partyHearingRule',
    code: 'PARTY_HEARING_RULE_NOT_ADOPTED',
    rule: (ruleRef) => ({ ruleRef, parties: ['REPORTER'], modes: ['WRITTEN'], allowExpressDecline: false }),
  },
  { field: 'publicExtractRule', code: 'PUBLIC_EXTRACT_NOT_AUTHORIZED', rule: (ruleRef) => ruleRef },
  {
    field: 'officeTimetableRule',
    code: 'OFFICE_TIMETABLE_RULE_REQUIRED',
    rule: (ruleRef) => ({ meetingId: randomUUID(), ruleRef, ordinaryChanges: 'REVIEW_EARLY_RETURN_LATE' }),
    policy: { decisionKind: 'SCHEDULE_VARIATION' },
  },
  {
    field: 'selectionWithdrawalRule',
    code: 'SELECTION_WITHDRAWAL_RULE_REQUIRED',
    rule: (ruleRef, deadline) => ({
      scopeId: randomUUID(),
      roundId: randomUUID(),
      eventId: randomUUID(),
      ruleRef,
      deadlinePolicyId: deadline.policyId,
      replacement: 'NEXT_ISSUED_RANK',
      filingClock: 'CENTRAL_RECEIPT_ENTRY',
    }),
    policy: { decisionKind: 'ELIGIBILITY' },
  },
  {
    field: 'entryCategoryRule',
    code: 'ENTRY_CATEGORY_AUTHORITY_REQUIRED',
    rule: (ruleRef) => ruleRef,
    policy: { decisionKind: 'ELIGIBILITY' },
  },
  {
    field: 'officeRosterRule',
    code: 'ROSTER_RULING_AUTHORITY_REQUIRED',
    rule: (ruleRef, deadline) => ({
      ruleRef,
      deadlinePolicyId: deadline.policyId,
      filingClock: 'CENTRAL_RECEIPT_ENTRY',
      amendments: 'PROSPECTIVE_ONLY',
    }),
    policy: { decisionKind: 'ELIGIBILITY' },
  },
  {
    field: 'officeHallReturnRule',
    code: 'OFFICE_HALL_RETURN_RULE_REQUIRED',
    rule: (ruleRef) => ({ ruleRef, custodianKeyDigest: 'sha256:' + '0'.repeat(64) }),
    policy: { decisionKind: 'SCHEDULE_VARIATION' },
  },
  {
    field: 'officePostponementRule',
    code: 'OFFICE_POSTPONEMENT_RULE_REQUIRED',
    rule: (ruleRef) => ruleRef,
    policy: { decisionKind: 'SCHEDULE_VARIATION', requiredConsultationRoles: ['TECHNICAL_DELEGATE'] },
  },
  { field: 'officeCopyDeliveryRule', code: 'OFFICE_COPY_DELIVERY_NOT_AUTHORIZED', rule: (ruleRef) => ruleRef },
];
/** @type {Field extends (typeof examples)[number]['field'] ? RuleCase[] : never} */
const optionalRules = examples;
const ruleNamed = (field) => optionalRules.find((item) => item.field === field);

/**
 * A policy carrying the named optional rules, each on its own adopted clause, citing only `cited` of them.
 * @param {ReturnType<typeof procedureOffice>} office
 * @param {{ policyId: string }} deadline
 * @param {string[]} fields
 * @param {{ cited?: string[], [field: string]: unknown }} [changes] Other policy fields.
 */
function ruledPolicy(office, deadline, fields, { cited = [], ...changes } = {}) {
  const policy = { ruleRefs: [office.doc] };
  for (const field of fields) {
    const { rule, policy: needs } = ruleNamed(field);
    const clause = office.clause('Clause for ' + field);
    Object.assign(policy, needs, { [field]: rule(clause, deadline) });
    if (cited.includes(field)) policy.ruleRefs.push(clause);
  }
  return office.policy({ ...policy, ...changes });
}

function adoptedEdition(office) {
  const policies = [validateRecord('AuthorityPolicy', office.policy())];
  const { manifest, bundle } = office.adopt(policies);
  return {
    policies,
    manifest: validateRecord('EventRuleManifest', manifest),
    bundle: validateRecord('ProcedureBundle', bundle),
  };
}

test('clauses may share an adopted document only when its edition, bytes and applicability agree', (t) => {
  const office = procedureOffice(t);
  const { manifest, bundle, policies } = adoptedEdition(office);
  const input = structuredClone({ manifest, bundle, policies });
  const otherClause = validateRecord('RuleRef', office.clause('Another adopted clause'));
  const incomplete = { status: 409, code: 'RULE_REFERENCES_INCOMPLETE' };

  const edition = (ref) => ({ ...manifest, documents: [...manifest.documents, ref] });
  checkRuleClosure(edition(otherClause), policies, bundle);
  for (const change of [
    { edition: 'different' },
    { documentDigest: 'sha256:' + '1'.repeat(64) },
    { applicabilityId: randomUUID() },
  ]) {
    const other = { ...otherClause, ...change };
    assert.throws(() => checkRuleClosure(edition(other), policies, bundle), incomplete);
    // A consistent replacement document still has to agree with the clauses cited by the policies.
    assert.throws(() => checkRuleClosure({ ...manifest, documents: [other] }, policies, bundle), incomplete);
  }
  assert.deepEqual({ manifest, bundle, policies }, input);
});

test('adoption requires one item of evidence per document and one record per pinned policy', (t) => {
  const { manifest, bundle, policies } = adoptedEdition(procedureOffice(t));
  const incomplete = { status: 409, code: 'RULE_REFERENCES_INCOMPLETE' };
  const [item] = manifest.adoptionEvidence;
  for (const adoptionEvidence of [[], [item, item], [{ ...item, documentId: randomUUID() }]]) {
    assert.throws(() => checkRuleClosure({ ...manifest, adoptionEvidence }, policies, bundle), incomplete);
  }
  assert.throws(() => checkRuleClosure(manifest, [], bundle), incomplete);
  assert.throws(() => checkRuleClosure(manifest, [...policies, ...policies], bundle), incomplete);
  checkRuleClosure(manifest, policies, bundle);
});

test('the adopted clauses cover fee waivers and report deadlines as well as the decision', (t) => {
  const office = procedureOffice(t);
  const { manifest, bundle, policies } = adoptedEdition(office);
  const fee = validateRecord('FeePolicy', {
    policyId: randomUUID(),
    scope: manifest.scope,
    caseKind: 'APPEAL',
    currency: 'EUR',
    liabilityMinorUnits: '6000',
    ruleRefs: manifest.documents,
    waiverRuleRefs: [office.clause('Waivers')],
  });
  const report = validateRecord('ReportRecipientPolicy', {
    policyId: randomUUID(),
    scope: manifest.scope,
    reportKind: 'APPEAL_REGISTER',
    authorRole: 'CLERK',
    recipient: 'Technical office',
    caseKinds: ['APPEAL'],
    ruleRefs: [office.clause('Reporting')],
    allowedChannels: ['PAPER'],
    deadlinePolicyId: null,
  });
  const edition = {
    ...bundle,
    appealPolicies: bundle.appealPolicies.map((appeal) => ({ ...appeal, feePolicyRef: fee.policyId })),
    feePolicies: [fee],
    reportPolicies: [report],
  };
  checkRuleClosure(manifest, policies, edition);
  const incomplete = { status: 409, code: 'RULE_REFERENCES_INCOMPLETE' };
  assert.throws(() => checkRuleClosure(manifest, policies, { ...edition, feePolicies: [] }), incomplete);
  const textOnly = validateRecord('RuleRef', { ...fee.waiverRuleRefs[0], verification: 'TEXT_VERIFIED' });
  assert.throws(
    () => checkRuleClosure(manifest, policies, { ...edition, feePolicies: [{ ...fee, waiverRuleRefs: [textOnly] }] }),
    incomplete,
  );
  const missing = { ...report, deadlinePolicyId: randomUUID() };
  assert.throws(() => checkRuleClosure(manifest, policies, { ...edition, reportPolicies: [missing] }), incomplete);
});

test('adoption requires the exact notice and appeal policies named by each authority', (t) => {
  const office = procedureOffice(t);
  for (const field of ['noticePolicyId', 'appealPolicyId']) {
    const authority = office.policy({ [field]: randomUUID() });
    assert.deepEqual(adoptionRefusal(office, [authority], {}), { status: 409, code: 'RULE_REFERENCES_INCOMPLETE' });
  }
  office.adopt([office.policy()]);
});

for (const { field, code } of optionalRules) {
  test(`${field} is confirmed on an adopted clause the policy cites and refused with ${code} otherwise`, (t) => {
    const office = procedureOffice(t);
    const { deadline, procedures } = closureProcedures(office);
    // The rule's clause is an adopted clause, but the policy does not cite it.
    assert.deepEqual(adoptionRefusal(office, [ruledPolicy(office, deadline, [field])], procedures), {
      status: 409,
      code,
    });
    // The same policy citing the clause satisfies the rule's other conditions, so the edition is confirmed.
    const { manifest } = office.adopt([ruledPolicy(office, deadline, [field], { cited: [field] })], procedures);
    assert.equal(manifest.revision, '1');
  });
}

test('an appeal remand and a final selection are confirmed only on adopted clauses their policies cite', (t) => {
  const office = procedureOffice(t);
  const remandClause = office.clause('Remand for rehearing');
  const selectionClause = office.clause('Final selection');
  const panel = { method: 'PANEL', minimumDistinctMembers: 2, quorumRequired: 2, requiredSeats: [] };
  /** An ordinary appeal whose merits panel may remit to a rehearing panel, and the final result list. */
  function remandAdoption({ meritsCites = true, finalsCite = true } = {}) {
    const admission = office.policy({ decisionKind: 'APPEAL', permittedEffectKinds: ['SET_ADMISSIBILITY'] });
    const merits = office.policy({
      ...panel,
      decisionKind: 'APPEAL',
      permittedEffectKinds: ['SET_APPEAL_DISPOSITION'],
      ruleRefs: meritsCites ? [office.doc, remandClause] : [office.doc],
    });
    const rehearing = office.policy({ ...panel, permittedEffectKinds: ['MANUAL_OUTCOME_ONLY'] });
    const remedy = office.appealPolicy({
      policyId: randomUUID(),
      ordinaryAppealAllowed: true,
      admissibilityAuthorityPolicyId: admission.policyId,
      meritsAuthorityPolicyId: merits.policyId,
      remandRule: {
        rehearingPolicyId: rehearing.policyId,
        ruleRef: remandClause,
        excludeOriginalDecisionMakers: true,
        excludeAppealDecisionMakers: true,
      },
    });
    return {
      policies: [admission, merits, rehearing],
      procedures: {
        appealPolicies: [office.appealPolicy(), remedy],
        publicationPolicies: [finalResults(finalsCite ? [selectionClause] : [office.doc], selectionClause)],
      },
    };
  }
  const refusal = ({ policies, procedures }) => adoptionRefusal(office, policies, procedures);

  // The merits panel does not cite the adopted remand clause.
  assert.deepEqual(refusal(remandAdoption({ meritsCites: false })), {
    status: 409,
    code: 'APPEAL_REMAND_RULE_REQUIRED',
  });
  // The final result list selects under an adopted clause it does not cite.
  assert.deepEqual(refusal(remandAdoption({ finalsCite: false })), {
    status: 409,
    code: 'SELECTION_RULE_NOT_ADOPTED',
  });
  const { policies, procedures } = remandAdoption();
  const { manifest } = office.adopt(policies, procedures);
  assert.equal(manifest.revision, '1');
});

test('a refused edition names the first failing closure check', (t) => {
  const office = procedureOffice(t);
  const { deadline, procedures } = closureProcedures(office);
  const refusal = (policy, bundle = procedures) => adoptionRefusal(office, [policy], bundle);

  // Two failing rules on one policy: the rule checked earlier names the code.
  assert.deepEqual(refusal(ruledPolicy(office, deadline, ['partyHearingRule', 'publicExtractRule'])), {
    status: 409,
    code: 'PARTY_HEARING_RULE_NOT_ADOPTED',
  });
  assert.deepEqual(refusal(ruledPolicy(office, deadline, ['officeRosterRule', 'officeCopyDeliveryRule'])), {
    status: 409,
    code: 'ROSTER_RULING_AUTHORITY_REQUIRED',
  });

  // A policy without its notice or appeal policy in the bundle is refused as incomplete, but a failing rule on it
  // is reported first.
  for (const missing of [{ noticePolicyId: randomUUID() }, { appealPolicyId: randomUUID() }]) {
    assert.deepEqual(refusal(ruledPolicy(office, deadline, [], missing)), {
      status: 409,
      code: 'RULE_REFERENCES_INCOMPLETE',
    });
    assert.deepEqual(refusal(ruledPolicy(office, deadline, ['caseWithdrawalRule'], missing)), {
      status: 409,
      code: 'WITHDRAWAL_RULE_NOT_ADOPTED',
    });
  }

  // A publication clause verified only as text fails before the authority policies are checked.
  const textOnly = {
    ...procedures,
    publicationPolicies: [finalResults([{ ...office.doc, verification: 'TEXT_VERIFIED' }])],
  };
  assert.deepEqual(refusal(ruledPolicy(office, deadline, ['caseWithdrawalRule']), textOnly), {
    status: 409,
    code: 'PUBLICATION_RULE_NOT_ADOPTED',
  });
});
