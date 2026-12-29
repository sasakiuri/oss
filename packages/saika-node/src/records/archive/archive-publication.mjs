// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Reads an issued publication on a verified archive snapshot (archive.mjs verify and compare-rules) or on the live
// ledger (selection withdrawal and advancement).
import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import {
  authorityPayloadDigest as digest,
  candidateMatchesPublication,
  citesAdoptedRule,
  resultIssueFormats,
} from '../../procedure-validation.mjs';
import { qualificationPolicy } from '../../qualification-standings.mjs';
import { readBundle } from '../../rule-manifest.mjs';
import { RecordIntegrityError, validateRecord } from '../../wire.mjs';
import { BlobStore } from '../evidence/blob-store.mjs';
import { parseReservedCut } from '../results/candidate-input.mjs';
import { readNativePublicationHead } from '../results/native-publication-reader.mjs';
import { readQualificationRows, reportLines } from '../results/printed-results.mjs';
import { candidateChunks, rendererFor } from '../results/result-renderers.mjs';
import { verifyVenueEdition } from '../results/venue-record-signatures.mjs';

import { compareArchivedRules } from './archive-rule-comparison.mjs';
import { reviewFiledSelection, reviewFiledOpeningScores } from './archived-selection.mjs';

function check(condition, detail) {
  if (!condition) throw new RecordIntegrityError('Archived publication: ' + detail);
}

function measure(parts) {
  const hash = createHash('sha256');
  let size = 0;
  for (const part of parts) {
    // Renderers yield null between batches. Stored chunks are byte arrays.
    if (part === null) continue;
    const bytes = Buffer.from(part);
    hash.update(bytes);
    size += bytes.length;
  }
  return { digest: 'sha256:' + hash.digest('hex'), sizeBytes: String(size) };
}

/** @param {import('../results/candidate-input.mjs').CandidateInput} cut */
function readRules(db, r, cut, dependencies) {
  const basis = dependencies.filter((item) => ['RULE', 'ENGINE'].includes(item.kind));
  check(digest(basis) === cut.procedure.ruleBasisDigest, 'rule dependencies differ from the reserved editions');
  const blobs = new BlobStore(db, { readOnly: true });
  const lookup = db.prepare(
    "SELECT principal,record FROM authority_registry WHERE workspace=? AND meet=? AND kind='rules' AND id=? AND version=?",
  );
  const bundles = [];
  const selectionPolicies = [];
  const rules = basis
    .filter((dep) => dep.kind === 'RULE')
    .map((dep) => {
      const row = lookup.get(r.workspace, r.meet, dep.id, BigInt(dep.revision));
      check(row, 'missing rule edition ' + dep.id + ' revision ' + dep.revision);
      const manifest = validateRecord('EventRuleManifest', JSON.parse(row.record));
      check(
        manifest.activation === 'VERIFIED_FOR_EVENT' &&
          digest(manifest) === dep.digest &&
          manifest.calculationBundleDigest === cut.qualification.digest,
        'adopted rule edition or calculation bundle differs',
      );
      const bundle = readBundle(db, r.workspace, r.meet, manifest.procedureBundleDigest);
      const policy = bundle.publicationPolicies.find(
        (item) => item.policyId === cut.procedure.policyId && item.purpose === cut.purpose,
      );
      check(policy && digest(policy) === cut.procedure.policyDigest, 'publication policy differs');
      selectionPolicies.push({ documents: manifest.documents, policies: bundle.publicationPolicies });
      bundles.push({ id: bundle.bundleId, revision: bundle.revision, digest: bundle.bundleDigest });
      blobs.content(r.workspace, row.principal, manifest.calculationBundleDigest, manifest.scope);
      for (const ref of manifest.documents) {
        // The blob store serves only verified originals (an archive's are also rehashed by inspectArchive). Resolve each
        // reference under its original custodian and scope.
        blobs.content(r.workspace, row.principal, ref.documentDigest, manifest.scope);
      }
      return { ...dep, procedureBundleDigest: bundle.bundleDigest, documents: manifest.documents };
    });
  check(rules.length && digest(bundles) === cut.procedure.procedureDigest, 'missing or different procedure bundle');
  return { rules, selectionPolicies };
}

/** @param {import('../results/candidate-input.mjs').CandidateInput} cut */
function readSources(db, r, cut) {
  const read = db.prepare(
    'SELECT record,source_command FROM venue_result_submissions WHERE workspace=? AND meet=? AND scope=? AND id=?',
  );
  const original = db.prepare(
    "SELECT 1 FROM blob_uploads WHERE workspace=? AND expected_digest=? AND expected_size=? AND state='VERIFIED' LIMIT 1",
  );
  return cut.sources.map((source) => {
    const row = read.get(r.workspace, r.meet, r.scope, source.submissionId);
    check(row, 'missing venue submission ' + source.submissionId);
    const edition = validateRecord('VenueSubmissionRecord', JSON.parse(row.record));
    /** @type {any} The filed command is checked against the reserved edition below. */
    const command = parseWireJson(row.source_command);
    check(
      command.targetId === source.submissionId &&
        edition.submissionId === source.submissionId &&
        edition.venueId === source.venueId &&
        edition.manifestDigest === source.manifestDigest &&
        digest(command.payload.manifest) === source.manifestDigest &&
        digest(command.payload.manifest.artifactRefs) === digest(edition.artifactRefs),
      'venue submission differs from the reserved edition',
    );
    for (const ref of edition.artifactRefs)
      check(original.get(r.workspace, ref.digest, BigInt(ref.sizeBytes)), 'missing venue document ' + ref.digest);
    let signingKeySha256 = null;
    if (command.payload.ownerAttestation)
      check(
        edition.ownerAttestation && digest(edition.ownerAttestation) === digest(command.payload.ownerAttestation),
        'filed venue attestation differs',
      );
    if (edition.ownerAttestation) {
      const { nodeId, epoch } = edition.resultOwner;
      const key = db.prepare('SELECT spki FROM venue_record_keys WHERE node=? AND epoch=?').get(nodeId, epoch);
      check(key, 'missing verification key for venue owner ' + nodeId);
      const der = Buffer.from(key.spki, 'hex');
      verifyVenueEdition(edition.ownerAttestation, edition, createPublicKey({ key: der, type: 'spki', format: 'der' }));
      signingKeySha256 = createHash('sha256').update(der).digest('hex');
    }
    return {
      submissionId: edition.submissionId,
      venueId: edition.venueId,
      manifestDigest: source.manifestDigest,
      resultOwner: edition.resultOwner ?? null,
      signingKeySha256,
    };
  });
}

// The caller opens a verified archive snapshot or the live ledger; either way the stored originals it reads are
// verified uploads.
export function readIssuedPublication(db, identity, publicationId) {
  const r = db
    .prepare(
      `SELECT r.job,r.workspace,r.meet,r.scope,r.publication,r.candidate,CAST(r.edition AS TEXT) AS edition,
    r.renderer,r.cut,c.record AS candidate_record,f.record AS receipt,f.command
    FROM final_certifications f JOIN candidate_reservations r USING(job) JOIN result_candidates c USING(job)
    WHERE f.workspace=? AND f.id=? AND r.workspace=f.workspace AND r.scope=f.scope AND r.meet=? AND r.publication=f.id`,
    )
    .get(identity.workspaceId, publicationId, identity.meetId);
  check(r, 'no issued results for ' + publicationId);
  /** @type {any} The issue command is checked below. */
  const command = parseWireJson(r.command);
  const schema = resultIssueFormats[command.operation]?.schema;
  check(schema && command.targetId === publicationId, 'invalid issue command');
  const receipt = validateRecord(schema, JSON.parse(r.receipt));
  const candidate = validateRecord('ResultCandidate', JSON.parse(r.candidate_record));
  const { candidateDigest, ...fields } = candidate;
  const { cutDigest, ...cut } = parseReservedCut(r.cut);
  check(
    candidateMatchesPublication(command, candidate) &&
      receipt.publicationId === publicationId &&
      receipt.candidateDigest === candidateDigest &&
      digest(fields) === candidateDigest &&
      candidate.plannedPublicationId === publicationId &&
      candidate.candidateId === r.candidate &&
      receipt.candidateId === r.candidate &&
      receipt.edition === r.edition &&
      candidate.result.plannedEdition === r.edition &&
      receipt.scopeId === r.scope &&
      candidate.scopeId === r.scope &&
      candidate.workspaceId === r.workspace,
    'issued receipt and reserved candidate differ',
  );
  check(
    digest(cut) === cutDigest &&
      candidate.result.sourceCutDigest === cutDigest &&
      cut.qualification &&
      cut.scopeId === r.scope &&
      cut.workspaceId === r.workspace &&
      cut.purpose === candidate.publicationPurpose &&
      digest(cut.sources.map((s) => s.submissionId)) === digest(candidate.result.inputSubmissionIds) &&
      digest(cut.inputSubmissionIds) === digest(candidate.result.inputSubmissionIds),
    'reserved inputs differ',
  );
  const [artifact] = candidate.artifacts;
  check(candidate.artifacts.length === 1 && artifact.rendererDigest === r.renderer, 'reserved artifact differs');
  const { rules, selectionPolicies } = readRules(db, r, cut, candidate.dependencies);
  const sources = readSources(db, r, cut);
  verifyArtifact(candidateChunks(db, r.job), artifact);
  // These reads belong to this edition and snapshot. A review without adopted terms can skip the rows.
  let rows, terms;
  return {
    r,
    cut: { ...cut, cutDigest },
    rules,
    sources,
    artifact,
    matches(reader, scope, publication) {
      return (
        db === reader && r.workspace === scope.workspaceId && r.meet === scope.meetId && r.publication === publication
      );
    },
    rows() {
      return (rows ??= readQualificationRows(reportLines(candidateChunks(db, r.job))));
    },
    selectionTerms() {
      if (terms === undefined) terms = readSelectionTerms(cut, selectionPolicies);
      return terms;
    },
  };
}

function verifyArtifact(parts, artifact) {
  const actual = measure(parts);
  check(
    actual.digest === artifact.digest && actual.sizeBytes === artifact.sizeBytes,
    'filed or reproduced document differs from the issued artifact',
  );
}

// A new engine compares against the ranks actually issued. Only reproduction requires the archived renderer.
export function comparePublicationRules(db, identity, publicationId, policyBytes) {
  const { r, cut, artifact } = readIssuedPublication(db, identity, publicationId);
  return compareArchivedRules(db, r, cut, artifact, policyBytes);
}

export function readWithdrawalStandings(
  db,
  identity,
  list,
  originalListDigest,
  ruleManifestDigest,
  revised,
  requireCurrent,
  previous,
) {
  const issued = previous?.matches(db, identity, list.publicationId)
    ? previous
    : readIssuedPublication(db, identity, list.publicationId);
  const head = readNativePublicationHead(db, identity.workspaceId, list.publicationId);
  if (requireCurrent) check(head?.currentStatus === 'CURRENT', 'withdrawal requires current issued standings');
  check(
    issued.r.scope === list.scopeId &&
      issued.artifact.digest === list.documentDigest &&
      issued.rules.some((dep) => dep.digest === ruleManifestDigest),
    'withdrawal paper refers to another scope, adoption or document',
  );
  const rows = issued.rows();
  const assessment = assessSelection(list, issued, originalListDigest);
  if (revised.nextRound) {
    const terms = issued.selectionTerms();
    check(
      terms &&
        reviewFiledOpeningScores(
          rows.values(),
          revised.entryIds,
          revised.nextRound,
          terms.openingScoreRules,
          revised.selectionRoundId,
        ).state === 'CONSISTENT_WITH_ISSUED_RANKS',
      'the revised paper contains unconfirmed opening entries',
    );
  }
  return { rows, assessment };
}

function readSelectionTerms(cut, selectionPolicies) {
  let terms;
  for (const { documents, policies: adoptedPolicies } of selectionPolicies) {
    const policies = adoptedPolicies.filter((p) => p.purpose === cut.purpose);
    const [policy] = policies;
    check(
      policies.length === 1 &&
        policy.policyId === cut.procedure.policyId &&
        digest(policy) === cut.procedure.policyDigest,
      'issued publication policy differs',
    );
    if (!policy.archivedSelection) return null;
    terms = validateRecord('ArchivedSelectionTerms', policy.archivedSelection);
    const openingRules = terms.openingScoreRules ?? [];
    const adopted = (ref) => citesAdoptedRule({ documents }, policy, ref);
    check(
      adopted(terms.ruleRef) &&
        new Set(openingRules.map((rule) => rule.roundId)).size === openingRules.length &&
        openingRules.every((rule) => adopted(rule.ruleRef)),
      'selection clause differs from the issued adoption',
    );
  }
  check(terms, 'missing adopted selection policy');
  return terms;
}

/** @param {ReturnType<typeof readIssuedPublication>} issued */
export function assessSelection(list, issued, filedListDigest) {
  const { r, cut, artifact } = issued;
  check(cut.purpose === 'FINAL_RESULTS', 'selection review requires issued final standings');
  const basis = {
    publicationId: r.publication,
    scopeId: r.scope,
    edition: r.edition,
    issuedDocumentDigest: artifact.digest,
    sourceCutDigest: cut.cutDigest,
    filedListDigest,
    ...(list.selectionRoundId && { filedRoundId: list.selectionRoundId }),
  };
  const terms = issued.selectionTerms();
  if (!terms) return { ...basis, state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'NO_ADOPTED_SELECTION_TERMS' };
  const rows = issued.rows();
  const review = {
    ...basis,
    ruleRef: terms.ruleRef,
    ...reviewFiledSelection(rows.values(), terms.places, list.entryIds),
  };
  if (!list.nextRound || review.state !== 'CONSISTENT_WITH_ISSUED_RANKS') return review;
  return {
    ...review,
    ...reviewFiledOpeningScores(
      rows.values(),
      list.entryIds,
      list.nextRound,
      terms.openingScoreRules,
      list.selectionRoundId,
    ),
  };
}

export function replayArchivedPublication(db, identity, publicationId) {
  const { r, cut, rules, sources, artifact } = readIssuedPublication(db, identity, publicationId);
  const plan = { scopeId: r.scope, scope: { meetId: r.meet }, basis: rules };
  const qualification = qualificationPolicy({ db, blobs: new BlobStore(db, { readOnly: true }) }, r.workspace, plan);
  check(qualification && digest(qualification) === digest(cut.qualification), 'filed calculation policy differs');
  const renderer = rendererFor(cut);
  check(renderer.digest === r.renderer, 'this reader does not contain the reserved renderer');
  verifyArtifact(renderer.document(db, r, cut), artifact);
  const schemaBytes = readFileSync(
    new URL(import.meta.resolve('@sasakiuri/saika-protocol/v3/contracts/wire.schema.json')),
  );
  return {
    publicationId,
    edition: r.edition,
    candidateId: r.candidate,
    sourceCutDigest: cut.cutDigest,
    artifact,
    readerSchemaSha256: createHash('sha256').update(schemaBytes).digest('hex'),
    calculationBundleDigest: cut.qualification.digest,
    rules,
    sources,
  };
}
