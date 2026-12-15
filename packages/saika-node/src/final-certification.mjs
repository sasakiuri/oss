// SPDX-License-Identifier: MIT
// @ts-check
import { createHash } from 'node:crypto';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { resultGrantDigest } from './auth.mjs';
import { approvedAction, requireAppointment } from './authority-registry.mjs';
import { hasTable } from './ledger-transaction.mjs';
import {
  authorityPayloadDigest as digest,
  containsScope,
  candidateMatchesPublication,
  resultIssueFormats,
} from './procedure-validation.mjs';
import { postingForCertification, recordPublicationPosting } from './publication-posting.mjs';
import { publicationStatusResponse } from './publication-source.mjs';
import { candidateChunks } from './result-candidates.mjs';
import { checkResultCases, reviewCases } from './result-case-review.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

function check(condition, code, status = 409) {
  if (!condition) throw new ApiError(status, code);
}
// Historical final receipts omit publicationPurpose. Both issue operations share one immutable publication series.
function resourceSelection(kind) {
  if (kind === 'notices') return 'publication_postings WHERE workspace=? AND scope=?';
  if (kind === 'candidate-approvals') return 'candidate_approvals WHERE workspace=? AND scope=?';
  const table = 'final_certifications WHERE workspace=? AND scope=?';
  if (kind === 'preliminary-issues')
    return table + " AND json_extract(record,'$.publicationPurpose')='PRELIMINARY_RESULTS'";
  if (kind === 'final-certifications') return table + " AND json_extract(record,'$.publicationPurpose') IS NULL";
  throw new ApiError(404, 'NOT_FOUND');
}
const official = (actor) => ['result-reviewer', 'result-publisher'].includes(actor.permission);
function validGrant(grants, pin, permission, now) {
  const g = grants.find((item) => item.grantId === pin.grantId);
  return g &&
    !g.revokedAt &&
    g.permission === permission &&
    g.personId === pin.personId &&
    g.principalId === pin.principalId &&
    g.scopeId === pin.scopeId &&
    Date.parse(g.validFrom) <= now &&
    now < Date.parse(g.validUntil) &&
    resultGrantDigest(g) === pin.grantDigest
    ? g
    : null;
}

export class FinalCertification {
  #currentPublications;
  /** The collaborators that certification and postings read. */
  #inputs;

  constructor(db, { config, candidates, venueResults, coverage, blobs, entries, readOnly = false }) {
    this.db = db;
    this.#inputs = { db, config, candidates, venueResults, coverage, blobs, entries };
    if (!readOnly) {
      db.exec(`CREATE TABLE IF NOT EXISTS candidate_approvals(workspace TEXT NOT NULL,scope TEXT NOT NULL,
        id TEXT NOT NULL, candidate TEXT NOT NULL, record TEXT NOT NULL, command BLOB NOT NULL,
        PRIMARY KEY(workspace,id)) STRICT;
        CREATE INDEX IF NOT EXISTS approvals_for_candidate ON candidate_approvals(workspace,candidate);
        CREATE TABLE IF NOT EXISTS final_certifications(workspace TEXT NOT NULL,scope TEXT NOT NULL,id TEXT NOT NULL,
        job TEXT NOT NULL UNIQUE REFERENCES result_candidates(job),record TEXT NOT NULL,authority TEXT NOT NULL,
        command BLOB NOT NULL,PRIMARY KEY(workspace,id)) STRICT;
        CREATE TABLE IF NOT EXISTS publication_postings(workspace TEXT NOT NULL,scope TEXT NOT NULL,id TEXT NOT NULL,
        publication TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(workspace,id),UNIQUE(workspace,publication),
        FOREIGN KEY(workspace,publication) REFERENCES final_certifications(workspace,id)) STRICT;
        CREATE TABLE IF NOT EXISTS result_publication_outbox(workspace TEXT NOT NULL,scope TEXT NOT NULL,
        revision INTEGER NOT NULL,head TEXT NOT NULL,state TEXT NOT NULL,cause TEXT NOT NULL,
        PRIMARY KEY(workspace,scope,revision),FOREIGN KEY(workspace,head) REFERENCES final_certifications(workspace,id)) STRICT;`);
      for (const table of [
        'candidate_approvals',
        'final_certifications',
        'publication_postings',
        'result_publication_outbox',
      ])
        for (const op of ['UPDATE', 'DELETE'])
          db.exec(`CREATE TRIGGER IF NOT EXISTS immutable_${table}_${op} BEFORE ${op} ON ${table}
          BEGIN SELECT RAISE(ABORT,'Immutable publication history'); END;`);
    }
    this.postingsAvailable = hasTable(db, 'publication_postings');
    this.available = hasTable(db, 'final_certifications');
  }

  recordPosting(actor, cmd) {
    return recordPublicationPosting(this.#inputs, actor, cmd);
  }

  checkGrant(actor, grants) {
    check(validGrant(grants, actor, actor.permission, Date.now()), 'RESULT_GRANT_CHANGED', 403);
  }

  assigned(actor) {
    const { venueResults, coverage } = this.#inputs;
    return (
      official(actor) &&
      venueResults.assigned(actor, actor.scopeId) &&
      coverage.registers.get(actor.scopeDigest)?.scopeId === actor.scopeId
    );
  }

  candidate(actor, id) {
    check(this.available && this.assigned(actor), 'NOT_FOUND', 404);
    const r = this.db
      .prepare(
        `SELECT r.job,r.cut,r.renderer,c.record FROM candidate_reservations r
      JOIN result_candidates c USING(job) JOIN candidate_job_status s USING(job)
      WHERE r.workspace=? AND r.meet=? AND r.scope=? AND r.scope_digest=? AND r.candidate=? AND s.state='SUCCEEDED'`,
      )
      .get(actor.workspaceId, actor.meetId, actor.scopeId, actor.scopeDigest, id);
    if (!r) throw new ApiError(404, 'NOT_FOUND');
    const candidate = JSON.parse(r.record),
      cut = JSON.parse(r.cut);
    check(
      ['FINAL_RESULTS', 'PRELIMINARY_RESULTS'].includes(candidate.publicationPurpose) &&
        candidate.publicationPurpose === cut.purpose &&
        cut.procedure.resultRelease &&
        cut.qualification,
      'NOT_FOUND',
      404,
    );
    return { candidate, cut, job: r.job, renderer: r.renderer };
  }

  get(actor, kind, id) {
    check(this.available && this.assigned(actor), 'NOT_FOUND', 404);
    if (kind === 'result-candidates') return this.candidate(actor, id).candidate;
    if (kind === 'notices') check(this.postingsAvailable, 'NOT_FOUND', 404);
    const row = this.db
      .prepare(`SELECT record FROM ${resourceSelection(kind)} AND id=?`)
      .get(actor.workspaceId, actor.scopeId, id);
    check(row, 'NOT_FOUND', 404);
    return JSON.parse(row.record);
  }

  list(actor, kind, after, limit) {
    if (!this.available || !this.assigned(actor) || (kind === 'notices' && !this.postingsAvailable)) return [];
    const sql =
      kind === 'result-candidates'
        ? `SELECT r.candidate AS id FROM candidate_reservations r JOIN result_candidates c USING(job)
      WHERE r.workspace=? AND r.scope=? AND json_extract(c.record,'$.result.resultRelease.audience')='ENROLLED_MEET_READERS' AND r.candidate>? ORDER BY r.candidate LIMIT ?`
        : `SELECT id FROM ${resourceSelection(kind)} AND id>? ORDER BY id LIMIT ?`;
    return this.db
      .prepare(sql)
      .all(actor.workspaceId, actor.scopeId, after ?? '', limit)
      .map((r) => r.id);
  }

  document(actor, id) {
    const { candidate, job } = this.candidate(actor, id);
    return { size: Number(candidate.artifacts[0].sizeBytes), chunks: candidateChunks(this.db, job) };
  }

  // Called under the enrollment register lock and the enclosing command's ledger write transaction.
  apply(actor, cmd, bytes, grants) {
    const { candidate, cut, job, renderer } = this.candidate(actor, cmd.payload.candidateId);
    const { candidateDigest, ...fields } = candidate;
    check(
      cmd.payload.candidateDigest === candidateDigest && digest(fields) === candidateDigest,
      'CANDIDATE_DIGEST_MISMATCH',
    );
    check(
      candidate.artifacts.length === 1 &&
        candidate.artifacts[0].rendererDigest === renderer &&
        candidate.technicalCompleteness === 'RECONCILED' &&
        candidate.result.sourceCutDigest === cut.cutDigest,
      'CANDIDATE_ARTIFACT_UNVERIFIED',
    );
    const { workspaceId, scopeId, scopeDigest, personId, principalId, grantId, grantDigest } = actor;
    const coverage = cut.receipt.coverageId;
    const current = this.#inputs.candidates.currentInput(actor, scopeId, cut.purpose, coverage);
    check(
      current.cut.cutDigest === cut.cutDigest && current.dependencyRevision === candidate.dependencyRevision,
      'CANDIDATE_DEPENDENCIES_CHANGED',
    );
    checkResultCases(current.cut);
    const revision = this.db
      .prepare(
        'SELECT CAST(publication_revision AS TEXT) AS revision FROM result_publication_series WHERE workspace=? AND scope=?',
      )
      .get(workspaceId, scopeId).revision;
    check(revision === candidate.expectedPublicationRevision, 'PUBLICATION_REVISION_CHANGED');
    const scope = this.#inputs.venueResults.plans.get(scopeId).scope;
    if (cmd.operation === 'ApproveCandidate') {
      const now = Date.now();
      check(validGrant(grants, actor, 'result-reviewer', now), 'REVIEWER_GRANT_CHANGED', 403);
      if (actor.appointmentId)
        requireAppointment(this.db, actor, scope, cmd.operation, now, 'REVIEWER_MANDATE_INACTIVE');
      const approval = validateRecord('CandidateApprovalRecord', {
        approvalId: cmd.targetId,
        candidateId: candidate.candidateId,
        candidateDigest,
        scopeId,
        scopeDigest,
        personId,
        principalId,
        grantId,
        grantDigest,
        approvedAt: new Date(now).toISOString(),
      });
      check(
        !this.db.prepare('SELECT 1 FROM candidate_approvals WHERE workspace=? AND id=?').get(workspaceId, cmd.targetId),
        'APPROVAL_ID_CONFLICT',
      );
      this.db
        .prepare('INSERT INTO candidate_approvals VALUES(?,?,?,?,?,?)')
        .run(workspaceId, scopeId, cmd.targetId, candidate.candidateId, JSON.stringify(approval), bytes);
      return resourceRef('candidate-approvals', cmd.targetId);
    }

    check(candidateMatchesPublication(cmd, candidate), 'PUBLICATION_PURPOSE_MISMATCH');
    check(cmd.targetId === candidate.plannedPublicationId, 'PUBLICATION_RESERVATION_MISMATCH');
    check(cmd.payload.expectedPublicationRevision === revision, 'PUBLICATION_REVISION_CHANGED');
    check(cmd.payload.caseCoverageId === coverage, 'RECEIPT_COVERAGE_CHANGED');
    if (this.#inputs.config.directorPublicationSource) {
      try {
        publicationStatusResponse(this.#inputs.config.directorPublicationSource, actor.meetId, cmd.targetId);
        throw new ApiError(409, 'PUBLICATION_ID_CONFLICT');
      } catch (error) {
        if (error.code !== 'NOT_FOUND') throw error;
      }
    }
    const pin = approvedAction(workspaceId, actor, cmd.operation, digest(cmd.payload), Date.now(), cmd.targetId);
    const evidence = this.authorityEvidence(actor, cmd, pin, scope);
    const now = Date.now();
    check(Date.parse(pin.validFrom) <= now && now < Date.parse(pin.validUntil), 'LOCAL_APPROVAL_REQUIRED', 403);
    check(validGrant(grants, actor, 'result-publisher', now), 'PUBLISHER_GRANT_CHANGED', 403);
    const mandate = requireAppointment(this.db, actor, scope, cmd.operation, now, 'PUBLISHER_MANDATE_INACTIVE');
    const signers = new Map();
    for (const attestation of pin.verifierAttestations) {
      const a = requireAppointment(
        this.db,
        { ...actor, ...attestation, appointmentGeneration: attestation.generation },
        scope,
        cmd.operation,
        now,
        'CERTIFYING_MANDATE_INACTIVE',
      );
      if (!signers.has(a.role)) signers.set(a.role, new Set());
      signers.get(a.role).add(a.personId);
    }
    for (const role of cut.procedure.requiredOfficialRoles) {
      const people = signers.get(role);
      check(people?.size, 'CERTIFYING_ROLES_INCOMPLETE');
      people.delete(people.values().next().value);
    }
    const resultRelease = cut.procedure.resultRelease;
    const approvals = this.approvals(actor, candidate, scope, resultRelease.profile, grants, now);
    const format = resultIssueFormats[cmd.operation];
    const postingNoticeId =
      cmd.operation === 'CertifyFinalResults' ? postingForCertification(this.#inputs, actor, cut, now) : null;
    const receipt = validateRecord(format.schema, {
      ...(postingNoticeId && { postingNoticeId }),
      ...(cmd.operation === 'IssuePreliminaryResults' && { publicationPurpose: cut.purpose }),
      publicationId: cmd.targetId,
      candidateId: candidate.candidateId,
      candidateDigest,
      scopeId,
      publicationRevision: (BigInt(revision) + 1n).toString(),
      edition: candidate.result.plannedEdition,
      authorityEvidenceId: cmd.payload.authorityEvidenceId,
      authorityEvidenceDigest: evidence,
      publisherPersonId: personId,
      publisherAppointmentId: mandate.appointmentId,
      publishedAt: new Date(now).toISOString(),
      approvalIds: approvals.map((a) => a.approvalId),
      resultRelease,
    });
    this.db.prepare('INSERT INTO final_certifications VALUES(?,?,?,?,?,?,?)').run(
      workspaceId,
      scopeId,
      cmd.targetId,
      job,
      JSON.stringify(receipt),
      JSON.stringify({
        grantId,
        grantDigest,
        publicationOwner: cut.publicationOwner,
        appointmentGeneration: mandate.generation,
        pin,
      }),
      bytes,
    );
    this.advance(workspaceId, scopeId, revision, cmd.targetId, 'CURRENT', cmd.commandId);
    return resourceRef(format.kind, cmd.targetId);
  }

  authorityEvidence(actor, cmd, pin, scope) {
    const { workspaceId, principalId } = actor;
    const { mediaType } = resultIssueFormats[cmd.operation];
    const upload = this.db
      .prepare(
        `SELECT expected_digest AS digest,scope FROM blob_uploads WHERE workspace=? AND owner=? AND upload_id=? AND state='VERIFIED'
      AND media_type=?`,
      )
      .get(workspaceId, principalId, cmd.payload.authorityEvidenceId, mediaType);
    check(
      upload &&
        containsScope(JSON.parse(upload.scope), scope) &&
        pin.evidenceRefs.some((ref) => ref.digest === upload.digest),
      'CERTIFICATION_EVIDENCE_REQUIRED',
    );
    const file = this.#inputs.blobs.content(workspaceId, principalId, upload.digest, scope, mediaType);
    check(file.size <= 262144, 'CERTIFICATION_EVIDENCE_INVALID');
    const bytes = Buffer.concat([...file.chunks]);
    check('sha256:' + createHash('sha256').update(bytes).digest('hex') === upload.digest, 'STORAGE_FAULT', 503);
    let statement;
    try {
      statement = validateRecord('ResultAuthorityStatement', parseWireJson(bytes));
    } catch {
      throw new ApiError(422, 'CERTIFICATION_EVIDENCE_INVALID');
    }
    const expected = {
      scopeId: actor.scopeId,
      candidateId: cmd.payload.candidateId,
      candidateDigest: cmd.payload.candidateDigest,
      verifierAttestations: pin.verifierAttestations,
    };
    check(digest(statement) === digest(expected), 'CERTIFICATION_EVIDENCE_MISMATCH');
    for (const a of pin.verifierAttestations)
      for (const ref of a.evidenceRefs) {
        check(ref.digest !== upload.digest, 'CERTIFICATION_EVIDENCE_REQUIRED');
        this.#inputs.blobs.content(workspaceId, principalId, ref.digest, scope);
      }
    return upload.digest;
  }

  approvals(actor, candidate, scope, profile, grants, now) {
    const seen = [];
    for (const row of this.db
      .prepare('SELECT record FROM candidate_approvals WHERE workspace=? AND candidate=? ORDER BY rowid DESC')
      .iterate(actor.workspaceId, candidate.candidateId)) {
      const a = JSON.parse(row.record);
      if (a.candidateDigest !== candidate.candidateDigest || a.scopeDigest !== actor.scopeDigest) continue;
      const g = validGrant(grants, a, 'result-reviewer', now);
      if (!g) continue;
      if (g.appointmentId) {
        try {
          requireAppointment(this.db, g, scope, 'ApproveCandidate', now, 'REVIEWER_MANDATE_INACTIVE');
        } catch (e) {
          if (e.code === 'REVIEWER_MANDATE_INACTIVE') continue;
          throw e;
        }
      }
      if (profile === 'club') return [a];
      const other = seen.find((b) => a.personId !== b.personId && a.principalId !== b.principalId);
      if (other) return [other, a];
      seen.push(a);
    }
    throw new ApiError(409, 'CURRENT_APPROVAL_QUORUM_REQUIRED');
  }

  advance(workspace, scope, revision, head, state, cause) {
    const row = this.db
      .prepare(
        `UPDATE result_publication_series SET publication_revision=publication_revision+1 WHERE workspace=? AND scope=? AND publication_revision=?
      RETURNING CAST(publication_revision AS TEXT) AS revision`,
      )
      .get(workspace, scope, BigInt(revision));
    check(row, 'PUBLICATION_REVISION_CHANGED');
    this.db
      .prepare('INSERT INTO result_publication_outbox VALUES(?,?,?,?,?,?)')
      .run(workspace, scope, BigInt(revision) + 1n, head, state, cause);
  }

  reviewAfterCommand(actor, cmd) {
    const caseChanged = ['case-clerk', 'procedure-official'].includes(actor.permission);
    if (!caseChanged && !['ConfirmRuleManifest', 'ConfirmReceiptCoverage'].includes(cmd.operation)) return;
    this.#currentPublications ??= this.db.prepare(
      `SELECT e.scope,e.head,CAST(e.revision AS TEXT) AS revision,r.cut,r.dependencies,r.scope_digest
      FROM result_publication_series s JOIN result_publication_outbox e ON e.workspace=s.workspace AND e.scope=s.scope AND e.revision=s.publication_revision
      JOIN final_certifications f ON f.workspace=e.workspace AND f.id=e.head JOIN candidate_reservations r ON f.job=r.job
      WHERE s.workspace=? AND e.state='CURRENT'`,
    );
    const current = this.#currentPublications.all(actor.workspaceId);
    for (const r of current) {
      const cut = JSON.parse(r.cut);
      let changed;
      if (caseChanged) {
        const plan = this.#inputs.venueResults.plans.get(r.scope);
        changed = !plan || reviewCases(this.#inputs, actor.workspaceId, plan.scope).digest !== cut.caseReview.digest;
      } else if (cmd.operation === 'ConfirmRuleManifest') {
        const ruleId = cmd.payload.manifest.manifestId;
        const dep = JSON.parse(r.dependencies).find((dep) => dep.kind === 'RULE' && dep.id === ruleId);
        if (dep) {
          const latest = this.db
            .prepare(
              "SELECT record FROM authority_registry WHERE workspace=? AND meet=? AND kind='rules' AND id=? ORDER BY version DESC LIMIT 1",
            )
            .get(actor.workspaceId, actor.meetId, ruleId);
          changed = !latest || digest(JSON.parse(latest.record)) !== dep.digest;
        }
      } else {
        const latest = this.db
          .prepare('SELECT id FROM receipt_coverage_scopes WHERE workspace=? AND scope=? ORDER BY seq DESC LIMIT 1')
          .get(actor.workspaceId, r.scope_digest);
        changed = latest?.id !== cut.receipt.coverageId;
      }
      if (changed) this.advance(actor.workspaceId, r.scope, r.revision, r.head, 'REVIEW_REQUIRED', cmd.commandId);
    }
  }

  venueChanged(record) {
    const { workspaceId, scopeId, submissionId } = record;
    const last = this.db
      .prepare(
        `SELECT head,state,CAST(revision AS TEXT) AS revision FROM result_publication_outbox
      WHERE workspace=? AND scope=? ORDER BY revision DESC LIMIT 1`,
      )
      .get(workspaceId, scopeId);
    if (last?.state === 'CURRENT')
      this.advance(workspaceId, scopeId, last.revision, last.head, 'REVIEW_REQUIRED', submissionId);
  }
}
