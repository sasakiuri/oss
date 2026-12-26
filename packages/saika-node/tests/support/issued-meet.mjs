// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The publication tests use resultOffice to submit and publish editions without selecting any finalists.
// selectionMeet adds the ruling and team papers, keeping the three archives its CLI readers need.
//
// The venue register must name the adopted rule edition by digest when the Node opens, so the rule edition, its
// policies and its procedure bundle are composed before the office opens (from IDs chosen here) and registered
// afterwards with the office's helpers. The office's own default edition is not adopted.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { resultGrantDigest } from '../../src/app/auth.mjs';
import {
  authorityPayloadDigest as digest,
  receiptScopeKey,
  resultIssueFormats,
} from '../../src/procedure-validation.mjs';

import { archiveLedger } from './archive-cli.mjs';
import { example, seal } from './procedure-fixtures.mjs';
import { officialFunctions, procedureOffice } from './procedure-office.mjs';
import { testDirectory } from './work-dir.mjs';

const sha256 = (/** @type {Buffer} */ bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const json = (/** @type {unknown} */ value) => Buffer.from(JSON.stringify(value));
const sheetType = 'application/vnd.saika.venue-results+json';
const policyType = 'application/vnd.saika.qualification-ranking-policy+json';

/**
 * The qualification as the venue reports it, in tenths. D and E tie on their totals, so the adopted shared-rank
 * policy issues them one rank and a policy with tie breaks would separate them. F did not start.
 */
const scores = {
  a: { totalX10: 985, innerTens: 9, seriesTotalsX10: [490, 495] },
  b: { totalX10: 970, innerTens: 7, seriesTotalsX10: [485, 485] },
  c: { totalX10: 960, innerTens: 6, seriesTotalsX10: [480, 480] },
  d: { totalX10: 950, innerTens: 5, seriesTotalsX10: [470, 480] },
  e: { totalX10: 950, innerTens: 4, seriesTotalsX10: [480, 470] },
  f: null,
};
/** The correction filed for the second edition: D shot 96.5, which moves it above C. */
const correctedD = { totalX10: 965, innerTens: 6, seriesTotalsX10: [480, 485] };

/**
 * The rule edition of the issued meet, composed before the office opens. It adopts one document, a shared-rank
 * qualification policy as its calculation bundle, a final publication procedure with selection terms for two
 * final rounds, and an eligibility policy that rules on withdrawals from the first of them.
 * @param {{ scope: any, manifestId: string }} office
 */
function composeEdition({ scope, manifestId }, posting) {
  const meetId = scope.meetId;
  const ids = {
    nodeId: randomUUID(),
    ownerEpoch: randomUUID(),
    eventId: randomUUID(),
    qualificationRoundId: randomUUID(),
    finalRoundId: randomUUID(),
    otherFinalRoundId: randomUUID(),
    finalRunId: randomUUID(),
    resultScopeId: randomUUID(),
    venueId: randomUUID(),
    sourceEpoch: randomUUID(),
    verifierId: randomUUID(),
  };
  const entries = Object.fromEntries(Object.keys(scores).map((key) => [key, randomUUID()]));
  const roundScope = (roundId) => ({
    meetId,
    coverage: 'ROUNDS',
    eventIds: [ids.eventId],
    roundIds: [roundId],
    cellIds: [],
    attemptIds: [],
  });
  const resultScope = roundScope(ids.qualificationRoundId);
  const ruleBytes = Buffer.from('Synthetic qualification and final rules ' + manifestId);
  const doc = {
    documentId: randomUUID(),
    documentDigest: sha256(ruleBytes),
    edition: '2026',
    clause: 'Qualification',
    applicabilityId: randomUUID(),
    verification: 'EVENT_ADOPTED',
  };
  const clause = (name) => ({ ...doc, clause: name });
  const rankingClause = clause('Qualification ranking'),
    selectionClause = clause('Final selection'),
    withdrawalClause = clause('Withdrawal before the final');
  const rankingPolicy = {
    form: 'ADJUDICATED_INDIVIDUAL_QUALIFICATION_V1',
    scopeId: ids.resultScopeId,
    ruleRef: rankingClause,
    tieBreaks: [],
    seriesCount: null,
    completeTie: 'SHARED_RANK',
  };
  const policyBytes = json(rankingPolicy);
  const finals = {
    policyId: randomUUID(),
    purpose: 'FINAL_RESULTS',
    requiredOfficialRoles: ['RTS_JURY'],
    allowAnnotatedUnresolvedProtests: false,
    requireNoUninterpretedInput: true,
    requireReceiptCoverage: true,
    requireAllRelatedDecisionEffectsApplied: true,
    ruleRefs: [selectionClause],
    resultRelease: { profile: 'club', audience: 'ENROLLED_MEET_READERS' },
    archivedSelection: {
      method: 'FIXED_PLACES_BY_ISSUED_RANK',
      places: 2,
      ruleRef: selectionClause,
      openingScoreRules: [
        { roundId: ids.finalRoundId, method: 'CARRY_ISSUED_TOTAL', ruleRef: selectionClause },
        { roundId: ids.otherFinalRoundId, method: 'START_AT_ZERO', ruleRef: selectionClause },
      ],
    },
  };
  // A fixed deadline an hour away makes the withdrawal filed during the fixture timely.
  const deadline = {
    policyId: randomUUID(),
    trigger: 'FIXED_TIME',
    durationSeconds: null,
    fixedAt: new Date(Date.now() + 3600000).toISOString(),
    boundary: 'INCLUSIVE',
    ruleRefs: [withdrawalClause],
    lateReceiptHandling: 'RECORD_THEN_ADMISSIBILITY_REVIEW',
  };
  const noticePolicy = {
    policyId: randomUUID(),
    purpose: 'DECISION_SERVICE',
    allowedChannels: ['PERSONAL_DELIVERY'],
    recipientSources: ['REPORTER'],
    deadlinePolicyId: null,
    ruleRefs: [doc],
  };
  const { policy: withdrawals } = example('RegisterAuthorityPolicy');
  const appealPolicy = {
    policyId: randomUUID(),
    scope,
    ordinaryAppealAllowed: false,
    standing: ['ATHLETE'],
    admissibilityAuthorityPolicyId: withdrawals.policyId,
    meritsAuthorityPolicyId: null,
    deadlinePolicyId: null,
    automaticStay: 'NONE',
    stayScopePolicyId: null,
    correctionAuthorityPolicyId: null,
    finalityRuleRefs: [clause('Ordinary appeal restrictions')],
    feePolicyRef: null,
  };
  Object.assign(withdrawals, {
    policyId: randomUUID(),
    eventRuleManifestId: manifestId,
    scope,
    decisionKind: 'ELIGIBILITY',
    method: 'INDIVIDUAL',
    minimumDistinctMembers: 1,
    quorumRequired: 1,
    requiredSeats: [{ role: 'RTS_JURY', count: 1 }],
    authorityRoles: ['RTS_JURY'],
    ruleRefs: [doc, withdrawalClause],
    permittedEffectKinds: ['MANUAL_OUTCOME_ONLY'],
    noticePolicyId: noticePolicy.policyId,
    appealPolicyId: appealPolicy.policyId,
    selectionWithdrawalRule: {
      scopeId: ids.resultScopeId,
      roundId: ids.finalRoundId,
      eventId: ids.eventId,
      ruleRef: withdrawalClause,
      deadlinePolicyId: deadline.policyId,
      replacement: 'NEXT_ISSUED_RANK',
      filingClock: 'CENTRAL_RECEIPT_ENTRY',
    },
  });
  appealPolicy.admissibilityAuthorityPolicyId = withdrawals.policyId;
  const { bundle } = example('RegisterProcedureBundle');
  Object.assign(bundle, {
    bundleId: randomUUID(),
    scope,
    deadlinePolicies: [deadline],
    appealPolicies: [appealPolicy],
    noticePolicies: [noticePolicy],
    publicationPolicies: [finals],
  });
  if (posting) {
    const window = {
      ...deadline,
      policyId: randomUUID(),
      trigger: 'OFFICIAL_POSTING',
      durationSeconds: '60',
      fixedAt: null,
      ruleRefs: [rankingClause],
    };
    const notice = {
      policyId: randomUUID(),
      purpose: 'OFFICIAL_POSTING',
      allowedChannels: ['OFFICIAL_BOARD'],
      deadlinePolicyId: window.policyId,
      ruleRefs: [rankingClause],
    };
    const { archivedSelection: _selection, ...common } = finals;
    bundle.deadlinePolicies.push(window);
    bundle.noticePolicies.push(notice);
    bundle.publicationPolicies.push({
      ...common,
      policyId: randomUUID(),
      purpose: 'PRELIMINARY_RESULTS',
      ruleRefs: [rankingClause],
      postingNoticePolicyId: notice.policyId,
    });
  }
  seal(bundle, 'bundleDigest');
  const { manifest } = example('ConfirmRuleManifest');
  Object.assign(manifest, {
    manifestId,
    scope,
    jurisdiction: 'LOCAL_NON_OFFICIAL',
    revision: '1',
    activation: 'VERIFIED_FOR_EVENT',
    scoreAuthority: 'MANUAL_ADJUDICATED',
    documents: [doc],
    adoptionEvidence: [
      {
        documentId: doc.documentId,
        printing: 'One',
        effectiveDate: new Date().toISOString().slice(0, 10),
        adoptionReference: 'Synthetic meet resolution',
        corrigenda: 'None',
        variations: 'None',
        participantCategory: 'All participants',
      },
    ],
    authorityPolicyPins: [
      { policyId: withdrawals.policyId, policyRevision: withdrawals.policyRevision, policyDigest: digest(withdrawals) },
    ],
    procedureBundleDigest: bundle.bundleDigest,
    calculationBundleDigest: sha256(policyBytes),
    verifiedByAppointmentIds: [ids.verifierId],
  });
  const venueRegister = {
    scopeId: ids.resultScopeId,
    scope: resultScope,
    venues: [{ venueId: ids.venueId, sourceEpoch: ids.sourceEpoch, entryIds: Object.values(entries) }],
    ruleDependencies: [
      { kind: 'RULE', id: manifestId, revision: manifest.revision, digest: digest(manifest) },
      { kind: 'ENGINE', id: randomUUID(), revision: '1', digest: sha256(policyBytes) },
    ],
  };
  const deskRegister = {
    scopeId: ids.resultScopeId,
    scope: resultScope,
    desks: [{ deskId: ids.nodeId, storeEpoch: ids.ownerEpoch, channel: 'Office', source: 'LOCAL' }],
  };
  return {
    ids,
    entries,
    resultScope,
    finalScope: roundScope(ids.finalRoundId),
    ruleBytes,
    policyBytes,
    rankingPolicy,
    doc,
    selectionClause,
    withdrawalClause,
    withdrawals,
    bundle,
    manifest,
    venueRegister,
    deskRegister,
  };
}

/** A client certificate fingerprint in the form enrollment stores it. */
const fingerprint = () => randomBytes(32).toString('hex').toUpperCase().match(/../g).join(':');

/**
 * Opens an office with a registered venue, adopted procedures and receipt coverage.
 * @param {import('node:test').TestContext} t
 */
export function resultOffice(t, { posting = false } = {}) {
  /** @type {ReturnType<typeof composeEdition>} */
  let edition;
  let grantsFile = '';
  const office = procedureOffice(t, {
    config: (opened) => {
      edition = composeEdition(opened, posting);
      // The enrollment register is read when a result official submits; its lock file sits beside it.
      grantsFile = join(testDirectory(t, 'issued-meet-grants'), 'grants.json');
      return {
        nodeId: edition.ids.nodeId,
        ownerEpoch: edition.ids.ownerEpoch,
        grants: grantsFile,
        venueResultRegisters: [edition.venueRegister],
        receiptDeskRegisters: [edition.deskRegister],
      };
    },
  });
  const { ids, entries, resultScope } = edition;
  const { workspaceId, meetId } = office.config;
  const scopeId = ids.resultScopeId,
    scopeDigest = receiptScopeKey(resultScope);
  const validFrom = new Date(Date.now() - 60000).toISOString(),
    validUntil = new Date(Date.now() + 3600000).toISOString();

  /** Uploads `bytes` as `owner` with the media type a reader checks, and returns its digest. */
  function upload(owner, bytes, mediaType = 'text/plain', uploadId = randomUUID()) {
    const submitter = office.as('evidence-submitter', {}, owner);
    const file = { uploadId, expectedDigest: sha256(bytes), expectedSize: String(bytes.length) };
    office.submit(submitter, 'BeginBlobUpload', { ...file, mediaType, scope: office.scope });
    office.store.blobs.put(workspaceId, owner, uploadId, 0, bytes.length, bytes);
    office.submit(submitter, 'CompleteBlobUpload', file);
    return file.expectedDigest;
  }
  const officePrincipal = office.clerk.principalId;

  // Adopt the composed edition. Its documents and calculation bundle are originals of the registrar's principal.
  assert.equal(upload(officePrincipal, edition.ruleBytes), edition.doc.documentDigest);
  assert.equal(upload(officePrincipal, edition.policyBytes, policyType), edition.manifest.calculationBundleDigest);
  const verifier = office.appoint({ appointmentId: ids.verifierId, eligibleFunctions: ['ConfirmRuleManifest'] });
  office.register(
    'RegisterAuthorityPolicy',
    { policy: edition.withdrawals, approvalEvidence: office.refs },
    edition.withdrawals.policyId,
  );
  office.register(
    'RegisterProcedureBundle',
    { bundle: edition.bundle, authorityEvidence: office.refs },
    edition.bundle.bundleId,
  );
  office.register(
    'ConfirmRuleManifest',
    { manifest: edition.manifest, expectedManifestRevision: '0' },
    edition.manifest.manifestId,
    {
      verifierAttestations: [
        {
          appointmentId: verifier.appointmentId,
          personId: verifier.personId,
          generation: verifier.generation,
          evidenceRefs: office.refs,
        },
      ],
    },
  );

  // Officials: the venue's result official, the receiving desk's clerk, the jury member who certifies and
  // publishes.
  const venueOfficial = office.appoint({ eligibleFunctions: ['SubmitVenueResult'] });
  const deskClerk = office.appoint({ role: 'CLERK', eligibleFunctions: ['ConfirmReceiptCoverage'] });
  const certifier = office.appoint({
    eligibleFunctions: posting
      ? ['IssuePreliminaryResults', 'RecordOfficialPosting', 'CertifyFinalResults']
      : ['CertifyFinalResults'],
  });

  // The receiving desk confirms that no filing is outstanding for the qualification round.
  const coverageFacts = {
    coverageId: randomUUID(),
    scope: resultScope,
    deskCuts: [
      {
        deskId: ids.nodeId,
        storeEpoch: ids.ownerEpoch,
        through: '0',
        paperRegisterDigest: null,
        confirmedByAppointmentId: deskClerk.appointmentId,
      },
    ],
    unknownChannels: [],
  };
  const coverageId = coverageFacts.coverageId;
  office.register(
    'ConfirmReceiptCoverage',
    { coverage: { ...coverageFacts, coverageDigest: digest(coverageFacts) } },
    coverageId,
    {
      deskRegisterDigest: digest(edition.deskRegister),
      deskAttestations: [
        {
          deskId: ids.nodeId,
          appointmentId: deskClerk.appointmentId,
          personId: deskClerk.personId,
          generation: deskClerk.generation,
          closedAt: new Date().toISOString(),
          evidenceRefs: office.refs,
        },
      ],
    },
  );

  // Result officials hold enrollment grants, as the service reads them from its register.
  const grants = [];
  function resultOfficial(permission, personId, appointment) {
    const grant = {
      grantId: randomUUID(),
      workspaceId,
      meetId,
      principalId: randomUUID(),
      permission,
      certificateFingerprint256: fingerprint(),
      tokenSha256: randomBytes(32).toString('hex'),
      validFrom,
      validUntil,
      scopeId,
      scopeDigest,
      personId,
      ...(appointment && {
        appointmentId: appointment.appointmentId,
        appointmentGeneration: appointment.generation,
      }),
    };
    grants.push(grant);
    writeFileSync(grantsFile, JSON.stringify(grants));
    const { grantId, principalId } = grant;
    return {
      ...office.as(permission, grant, principalId),
      grantId,
      grantDigest: resultGrantDigest(grant),
    };
  }
  const reviewer = resultOfficial('result-reviewer', randomUUID());
  const publisher = resultOfficial('result-publisher', certifier.personId, certifier);
  const venue = office.as(
    'venue-result-submitter',
    {
      scopeId,
      scopeDigest,
      venueId: ids.venueId,
      sourceEpoch: ids.sourceEpoch,
      personId: venueOfficial.personId,
      appointmentId: venueOfficial.appointmentId,
      appointmentGeneration: venueOfficial.generation,
    },
    randomUUID(),
  );
  const preparer = office.as(
    'candidate-preparer',
    { scopeId, scopeDigest, prepareCandidates: true, personId: randomUUID() },
    randomUUID(),
  );

  /**
   * Files a venue edition: a signed scoring original and the sheet that maps every entry to its record. Rows
   * of `reuse` keep their earlier result versions; the others get new ones.
   */
  function submitVenueEdition({ previous = null, sourceRevision = '1', results = scores, reuse = {}, originals = [] }) {
    const original = Buffer.from('Signed scoring original ' + randomUUID());
    const originalDigest = upload(venue.principalId, original);
    const page = office.store.venueResults.page(venue, scopeId, new URLSearchParams());
    const submissionId = randomUUID();
    const rows = Object.entries(entries).map(([key, entryId]) => {
      if (reuse[key]) return reuse[key];
      const score = results[key];
      return {
        entryId,
        resultRevisionId: randomUUID(),
        reportedResult: score ? (score.totalX10 / 10).toFixed(1) : 'DNS',
        qualification: score
          ? { status: 'RANKED', sourceDigest: originalDigest, ...score }
          : { status: 'DNS', sourceDigest: originalDigest },
      };
    });
    const sheet = json({
      workspaceId,
      meetId,
      scopeId,
      venueId: ids.venueId,
      sourceEpoch: ids.sourceEpoch,
      sourceRevision,
      submissionId,
      previousSubmissionId: previous,
      registerDigest: page.registerDigest,
      entries: rows,
    });
    const sheetDigest = upload(venue.principalId, sheet, sheetType);
    const artifact = (hash, size, mediaType) => ({
      digest: hash,
      sizeBytes: String(size),
      mediaType,
      rendererDigest: digest('Venue scoring desk'),
    });
    const sources = [...originals, { digest: originalDigest, size: original.length }];
    office.submit(
      venue,
      'SubmitVenueResult',
      {
        submissionId,
        expectedMeetRevision: page.meetRevision,
        manifest: {
          meetId,
          venueId: ids.venueId,
          entryIds: Object.values(entries),
          resultRevisionIds: rows.map((row) => row.resultRevisionId),
          dependencies: edition.venueRegister.ruleDependencies,
          unresolvedCaseIds: [],
          artifactRefs: [
            artifact(sheetDigest, sheet.length, sheetType),
            ...sources.map((source) => artifact(source.digest, source.size, 'text/plain')),
          ],
        },
      },
      submissionId,
    );
    return {
      submissionId,
      manifestDigest: office.read(preparer, 'venue-submissions', submissionId).manifestDigest,
      rows: Object.fromEntries(Object.keys(entries).map((key, index) => [key, rows[index]])),
      original: { digest: originalDigest, size: original.length },
    };
  }

  /** @param {'PRELIMINARY_RESULTS' | 'FINAL_RESULTS'} purpose */
  async function approveCandidate(purpose) {
    const { dependencyRevision } = office.store.candidates.input(preparer, scopeId, purpose, coverageId);
    const candidateId = randomUUID(),
      publicationId = randomUUID();
    const job = office.submit(
      preparer,
      'CreateResultCandidate',
      {
        scopeId,
        purpose,
        expectedDependencyRevision: dependencyRevision,
        caseCoverageId: coverageId,
        plannedPublicationId: publicationId,
      },
      candidateId,
    );
    for (const until = Date.now() + 20000; ; await delay(5)) {
      const { state, problem } = office.read(preparer, 'jobs', job.id);
      if (state === 'SUCCEEDED') break;
      assert.ok(['QUEUED', 'RUNNING'].includes(state), JSON.stringify(problem));
      assert.ok(Date.now() < until, 'The candidate is still rendering');
    }
    const candidate = office.read(reviewer, 'result-candidates', candidateId);
    office.submit(reviewer, 'ApproveCandidate', { candidateId, candidateDigest: candidate.candidateDigest });

    return { candidateId, publicationId, candidate, artifact: candidate.artifacts[0] };
  }

  /** Prepare one signed statement and approval that the publisher can retry unchanged.
   * @param {Awaited<ReturnType<typeof approveCandidate>>} approved
   */
  function prepareIssue(approved) {
    const { candidateId, publicationId, candidate } = approved;
    const operation =
      candidate.publicationPurpose === 'PRELIMINARY_RESULTS' ? 'IssuePreliminaryResults' : 'CertifyFinalResults';
    const format = resultIssueFormats[operation];
    // The certifying jury member signs an original; the statement names it and the candidate.
    const signed = upload(publisher.principalId, Buffer.from('Signed certification ' + candidateId));
    const verifierAttestations = [
      {
        appointmentId: certifier.appointmentId,
        personId: certifier.personId,
        generation: certifier.generation,
        evidenceRefs: [{ kind: 'DOCUMENT', digest: signed }],
      },
    ];
    const authorityEvidenceId = randomUUID();
    const statement = upload(
      publisher.principalId,
      json({ scopeId, candidateId, candidateDigest: candidate.candidateDigest, verifierAttestations }),
      format.mediaType,
      authorityEvidenceId,
    );
    const payload = {
      candidateId,
      candidateDigest: candidate.candidateDigest,
      expectedPublicationRevision: candidate.expectedPublicationRevision,
      caseCoverageId: coverageId,
      authorityEvidenceId,
    };
    // The local approval pins this exact payload and the statement. The office's principals share one approval
    // file, as the operator's approvals file serves every enrollment that reads it.
    publisher.authorityApprovals.push({
      workspaceId,
      meetId,
      principalId: publisher.principalId,
      authorityId: randomUUID(),
      operation,
      payloadDigest: digest(payload),
      validFrom,
      validUntil,
      verifiedByPersonId: randomUUID(),
      verificationMethod: 'Synthetic check of the signed certification',
      evidenceRefs: [{ kind: 'DOCUMENT', digest: statement }],
      verifierAttestations,
    });
    return {
      refusal: () => office.refusal(publisher, operation, payload, publicationId),
      issue() {
        office.submit(publisher, operation, payload, publicationId);
        const receipt = office.read(publisher, format.kind, publicationId);
        return { ...approved, receipt };
      },
    };
  }

  async function certify() {
    return prepareIssue(await approveCandidate('FINAL_RESULTS')).issue();
  }

  async function publishFirst() {
    const submission = submitVenueEdition({});
    return { ...(await certify()), ...submission };
  }

  async function publishCorrection(first) {
    // The venue corrects D. The new edition supersedes the first, which the office certifies again.
    const correction = submitVenueEdition({
      previous: first.submissionId,
      sourceRevision: '2',
      results: { ...scores, d: correctedD },
      reuse: Object.fromEntries(Object.entries(first.rows).filter(([key]) => key !== 'd')),
      originals: [first.original],
    });
    return { ...(await certify()), ...correction };
  }

  return {
    office,
    workspaceId,
    meetId,
    scopeId,
    ids,
    entries,
    rankingPolicy: edition.rankingPolicy,
    policyBytes: edition.policyBytes,
    manifest: edition.manifest,
    edition,
    upload,
    publishFirst,
    publishCorrection,
    submitVenueEdition,
    approveCandidate,
    prepareIssue,
    publisher,
    certifier,
  };
}

/** Capture the ruling before service and apply it before the next archive. */
async function ruleWithdrawal(meet, first, dir) {
  const { office, scopeId, ids, entries, edition, upload } = meet;
  const officePrincipal = office.clerk.principalId;
  const { finalScope } = edition;
  const judge = office.appoint({ eligibleFunctions: officialFunctions });
  // Selection papers for the final the first edition selects two places for: the records office's list, the
  // revised list after A withdrew, A's signed withdrawal and the round status reported by the range officer.
  const list = (entryIds, roundId = ids.finalRoundId) =>
    json({
      publicationId: first.publicationId,
      scopeId,
      documentDigest: first.artifact.digest,
      selectionRoundId: roundId,
      entryIds: entryIds.map((key) => entries[key]),
      nextRound: {
        roundId,
        runId: ids.finalRunId,
        openingScores: entryIds.map((key) => ({ entryId: entries[key], initialScoreX10: scores[key].totalX10 })),
      },
    });
  const reporter = randomUUID();
  const signedAt = new Date(Date.now() - 10000).toISOString();
  const papers = { original: list(['a', 'b']), revised: list(['b', 'c']) };
  papers.withdrawal = json({
    scopeId,
    roundId: ids.finalRoundId,
    entryId: entries.a,
    publicationId: first.publicationId,
    signedByRef: reporter,
    declaration: 'WITHDRAW',
    signedAt,
  });
  const refs = Object.fromEntries(
    Object.entries(papers).map(([key, bytes]) => [key, { kind: 'DOCUMENT', digest: upload(officePrincipal, bytes) }]),
  );
  papers.status = json({
    scopeId,
    roundId: ids.finalRoundId,
    runId: ids.finalRunId,
    reportedByRef: randomUUID(),
    observedAt: new Date(Date.now() - 5000).toISOString(),
    state: 'NOT_STARTED',
    withdrawalDigest: refs.withdrawal.digest,
  });
  refs.status = { kind: 'DOCUMENT', digest: upload(officePrincipal, papers.status) };

  // The ruling is filed in the final round's scope, outside the qualification result, so the certified edition
  // stays current while the jury rules.
  const caseId = office.file({
    caseKind: 'ELIGIBILITY',
    scope: finalScope,
    reportedByRef: reporter,
    evidenceRefs: [...office.refs, ...Object.values(refs)],
  });
  const actor = office.official(judge, [caseId], { manualOutcomeOwner: office.owner });
  office.route(actor, caseId, edition.withdrawals.policyId);
  const cut = office.freeze(actor, caseId, { scope: finalScope });
  const current = office.caseOf(caseId);
  const target = office.caseTarget(caseId);
  const effect = office.manualEffect(target, {
    evidenceRefs: [refs.original, refs.revised, refs.withdrawal, refs.status],
    selectionWithdrawal: {
      entryId: entries.a,
      originalListDigest: refs.original.digest,
      revisedListDigest: refs.revised.digest,
      withdrawalDigest: refs.withdrawal.digest,
      roundStatusDigest: refs.status.digest,
    },
  });
  const proposal = seal(
    {
      proposalId: randomUUID(),
      caseId,
      expectedCaseRevision: current.caseRevision,
      procedurePolicyId: edition.withdrawals.policyId,
      ruleManifestDigest: digest(edition.manifest),
      factsDigest: current.caseDigest,
      evidenceCutId: cut.cutId,
      evidenceCutDigest: cut.cutDigest,
      findings: 'A signed a timely withdrawal before the final started.',
      reasoning: 'The next issued rank replaces a withdrawn finalist.',
      ruleRefs: [edition.withdrawalClause],
      scope: current.scope,
      affectedTargets: [target],
      effects: [effect],
      noticePolicyId: edition.withdrawals.noticePolicyId,
      appealPolicyId: edition.withdrawals.appealPolicyId,
    },
    'proposalDigest',
  );
  office.draft(actor, proposal);
  const decision = office.issue(actor, proposal, edition.withdrawals, judge);
  const ruled = await archiveLedger(office.config.database, dir, 'ruled');
  office.serve(actor, judge, decision);
  // The application cites the revised list it puts into effect.
  const applied = office.applyManual(actor, decision, decision.proposal.effects[0], { evidenceRefs: [refs.revised] });
  office.confirm(actor, decision, [applied.id]);

  return { ruled, withdrawal: { decision, papers, caseId, receipt: office.caseOf(caseId) } };
}

function fileTeamSelections(meet, first) {
  const { office, scopeId, entries, upload } = meet;
  const officePrincipal = office.clerk.principalId;
  // Team standings and a selection that depends on them, filed with the office against the first edition.
  const member = (key, rows = first.rows) => ({ entryId: entries[key], resultRevisionId: rows[key].resultRevisionId });
  const teamPaper = (publication, teams) =>
    json({ scopeId, publicationId: publication.publicationId, documentDigest: publication.artifact.digest, teams });
  const teamPapers = {
    original: teamPaper(first, [
      { teamId: 'East', rank: 1, totalX10: 1955, members: [member('a'), member('b')] },
      { teamId: 'West', rank: 2, totalX10: 1910, members: [member('c'), member('d')] },
    ]),
  };
  // The register cites each selection paper by the upload it was filed as.
  const dependency = (entryKeys, teamIds) => {
    const selectionId = randomUUID(),
      uploadId = randomUUID();
    const bytes = json({
      scopeId,
      publicationId: first.publicationId,
      documentDigest: first.artifact.digest,
      teamPaperDigest: sha256(teamPapers.original),
      selectionId,
      entryIds: entryKeys.map((key) => entries[key]),
      teamIds,
      parentSelectionIds: [],
    });
    return { selectionId, paper: { uploadId, documentDigest: upload(officePrincipal, bytes, 'text/plain', uploadId) } };
  };
  const selections = { east: dependency(['a'], ['East']), west: dependency(['c'], ['West']) };
  const selectionRegister = json({ selections: Object.values(selections).map(({ paper }) => ({ paper })) });

  function revise(second) {
    teamPapers.revised = teamPaper(second, [
      { teamId: 'East', rank: 1, totalX10: 1955, members: [member('a', second.rows), member('b', second.rows)] },
      { teamId: 'West', rank: 2, totalX10: 1925, members: [member('c', second.rows), member('d', second.rows)] },
    ]);
  }
  return { teamPapers, selections, selectionRegister, revise };
}

/** @param {import('node:test').TestContext} t */
export async function selectionMeet(t) {
  const meet = resultOffice(t);
  const { office, edition } = meet;
  const dir = testDirectory(t, 'issued-meet-archives');
  const first = await meet.publishFirst();
  const { ruled, withdrawal } = await ruleWithdrawal(meet, first, dir);
  const { teamPapers, selections, selectionRegister, revise } = fileTeamSelections(meet, first);
  const issued = await archiveLedger(office.config.database, dir, 'issued');
  const second = await meet.publishCorrection(first);
  revise(second);
  const corrected = await archiveLedger(office.config.database, dir, 'corrected');
  return {
    meetId: meet.meetId,
    scopeId: meet.scopeId,
    ids: meet.ids,
    entries: meet.entries,
    bundle: edition.bundle,
    selectionClause: edition.selectionClause,
    withdrawalClause: edition.withdrawalClause,
    scores,
    first,
    second,
    withdrawal,
    teamPapers,
    selections,
    selectionRegister,
    archives: { ruled, issued, corrected },
  };
}
