// SPDX-License-Identifier: MIT
// @ts-check
import { createHash, randomUUID } from 'node:crypto';
import { on } from 'node:events';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';

import { hasTable, writeTransaction } from '../../ledger/ledger-transaction.mjs';
import { preliminaryStandings } from '../../preliminary-standings.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { qualificationPolicy, qualificationStandings } from '../../qualification-standings.mjs';
import { venueBulletin } from '../../venue-bulletin.mjs';
import { ApiError, problem, resourceRef, validateRecord } from '../../wire.mjs';

import { candidateSources } from './candidate-sources.mjs';
import { requireReportSpace } from './report-capacity.mjs';
import { checkResultCases, reviewCases } from './result-case-review.mjs';

// The renderer identity is the SHA-256 of these source files. Reservations and issued editions store it,
// and rendering, certification and archive replay compare it. Any byte change to the hashed files, even
// formatting or a comment, breaks queued jobs and the replay of issued editions. Tools that rewrite or
// annotate sources must skip these files; tests/self-hashed-sources.test.mjs pins the digests.
function rendererDigest(...files) {
  const hash = createHash('sha256');
  for (const file of files) hash.update(readFileSync(new URL(file, import.meta.url)));
  return 'sha256:' + hash.digest('hex');
}
const informationRenderer = rendererDigest('../../venue-bulletin.mjs');
const qualificationRenderer = rendererDigest('../../qualification-standings.mjs');
const preliminaryRenderer = rendererDigest('../../preliminary-standings.mjs', '../../qualification-standings.mjs');
export function rendererFor(cut) {
  if (cut.purpose === 'PRELIMINARY_RESULTS') return { digest: preliminaryRenderer, document: preliminaryStandings };
  if (cut.qualification) return { digest: qualificationRenderer, document: qualificationStandings };
  return { digest: informationRenderer, document: venueBulletin };
}
const mediaType = 'text/html; charset=utf-8';

export function* candidateChunks(db, job) {
  const read = db.prepare('SELECT bytes FROM candidate_artifact_chunks WHERE job=? AND ordinal=?');
  for (let i = 0; ; i++) {
    const row = read.get(job, i);
    if (!row) return;
    yield row.bytes;
  }
}

export class ResultCandidates {
  /** The collaborators that candidate inputs are read from. */
  #inputs;

  constructor(db, { config, venueResults, coverage, archivedInputs, blobs, entries, readOnly = false }) {
    this.db = db;
    this.#inputs = { db, config, venueResults, coverage, archivedInputs, blobs, entries };
    this.closed = false;
    this.running = false;
    if (!readOnly)
      db.exec(`
      CREATE TABLE IF NOT EXISTS candidate_source_heads(
        workspace TEXT NOT NULL,scope TEXT NOT NULL,purpose TEXT NOT NULL,digest TEXT NOT NULL,
        revision INTEGER NOT NULL,PRIMARY KEY(workspace,scope,purpose)) STRICT;
      CREATE TABLE IF NOT EXISTS result_publication_series(
        workspace TEXT NOT NULL,scope TEXT NOT NULL,last_edition INTEGER NOT NULL,publication_revision INTEGER NOT NULL,
        PRIMARY KEY(workspace,scope)) STRICT;
      CREATE TABLE IF NOT EXISTS candidate_reservations(
        job TEXT PRIMARY KEY, command TEXT NOT NULL UNIQUE,workspace TEXT NOT NULL,meet TEXT NOT NULL,
        scope TEXT NOT NULL,scope_digest TEXT NOT NULL,principal TEXT NOT NULL,person TEXT,
        candidate TEXT NOT NULL,publication TEXT NOT NULL,edition INTEGER NOT NULL,
        publication_revision TEXT NOT NULL,dependency_revision TEXT NOT NULL,cut TEXT NOT NULL,
        dependencies TEXT NOT NULL,renderer TEXT NOT NULL,source_command BLOB NOT NULL,
        UNIQUE(workspace,candidate),UNIQUE(workspace,publication),UNIQUE(workspace,scope,edition)) STRICT;
      CREATE TABLE IF NOT EXISTS candidate_job_status(
        job TEXT PRIMARY KEY REFERENCES candidate_reservations(job),state TEXT NOT NULL,revision INTEGER NOT NULL,
        attempt INTEGER NOT NULL,problem TEXT,cancellation BLOB) STRICT;
      CREATE INDEX IF NOT EXISTS candidate_job_queue ON candidate_job_status(state,job);
      CREATE TABLE IF NOT EXISTS candidate_artifact_chunks(
        job TEXT NOT NULL REFERENCES candidate_reservations(job),ordinal INTEGER NOT NULL,bytes BLOB NOT NULL,
        PRIMARY KEY(job,ordinal)) STRICT;
      CREATE TABLE IF NOT EXISTS result_candidates(
        job TEXT PRIMARY KEY REFERENCES candidate_reservations(job),record TEXT NOT NULL) STRICT;
    `);
    if (!readOnly) {
      for (const table of ['candidate_reservations', 'result_candidates'])
        for (const op of ['UPDATE', 'DELETE'])
          db.exec(`CREATE TRIGGER IF NOT EXISTS preserve_${table}_${op} BEFORE ${op} ON ${table}
            BEGIN SELECT RAISE(ABORT,'Immutable candidate record'); END;`);
      for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
        const row = op === 'INSERT' ? 'NEW' : 'OLD';
        db.exec(`CREATE TRIGGER IF NOT EXISTS sealed_candidate_chunks_${op} BEFORE ${op} ON candidate_artifact_chunks
          WHEN EXISTS(SELECT 1 FROM result_candidates WHERE job=${row}.job)
          BEGIN SELECT RAISE(ABORT,'Sealed candidate document'); END;`);
      }
    }
    this.available = hasTable(db, 'candidate_reservations');
  }

  assigned(actor) {
    return (
      actor.permission === 'candidate-preparer' &&
      actor.prepareCandidates === true &&
      this.#inputs.venueResults.assigned(actor, actor.scopeId) &&
      this.#inputs.coverage.registers.get(actor.scopeDigest)?.scopeId === actor.scopeId
    );
  }

  sources(actor, scopeId, purpose, coverageId) {
    return candidateSources(this.#inputs, actor, scopeId, purpose, coverageId);
  }

  input(actor, scopeId, purpose, coverageId) {
    if (!this.assigned(actor) || actor.scopeId !== scopeId) throw new ApiError(404, 'NOT_FOUND');
    return this.currentInput(actor, scopeId, purpose, coverageId);
  }

  currentInput(actor, scopeId, purpose, coverageId) {
    if (this.#inputs.config.mode !== 'ACTIVE') throw new ApiError(503, 'CAPABILITY_UNAVAILABLE');
    return writeTransaction(this.db, () => {
      const plan = this.#inputs.venueResults.plans.get(scopeId);
      if (!plan || !this.#inputs.venueResults.assigned(actor, scopeId)) throw new ApiError(404, 'NOT_FOUND');
      this.#inputs.archivedInputs.assertResolved(actor.workspaceId, scopeId);
      const pendingProtests = purpose === 'PRELIMINARY_RESULTS' ? new Set() : undefined;
      const caseReview = reviewCases(this.#inputs, actor.workspaceId, plan.scope, pendingProtests);
      const { cutDigest: venueCutDigest, ...sources } = candidateSources(
        this.#inputs,
        actor,
        scopeId,
        purpose,
        coverageId,
        pendingProtests,
      );
      /** @type {typeof sources & { venueCutDigest: string, caseReview: typeof caseReview, qualification?: ReturnType<typeof qualificationPolicy>, publicationOwner?: { nodeId: string, ownerEpoch: string, profileId: string } }} */
      const input = { ...sources, venueCutDigest, caseReview };
      if (['FINAL_RESULTS', 'PRELIMINARY_RESULTS'].includes(purpose) && sources.procedure)
        input.qualification = qualificationPolicy(this.#inputs, actor.workspaceId, plan);
      if (input.qualification && sources.procedure.resultRelease) {
        const { nodeId, ownerEpoch, profileId } = this.#inputs.config;
        input.publicationOwner = {
          nodeId: validateRecord('Id', nodeId),
          ownerEpoch: validateRecord('Id', ownerEpoch),
          profileId: validateRecord('Id', profileId),
        };
      }
      const cut = { ...input, cutDigest: digest(input) };
      if (!cut.receipt.dependency) throw new ApiError(409, 'RECEIPT_COVERAGE_REQUIRED');
      if (!cut.procedure) throw new ApiError(409, cut.procedureProblem);
      const head = this.db
        .prepare(
          `INSERT INTO candidate_source_heads VALUES(?,?,?,?,1)
        ON CONFLICT(workspace,scope,purpose) DO UPDATE SET digest=excluded.digest,
        revision=revision+(digest<>excluded.digest) RETURNING CAST(revision AS TEXT) AS revision`,
        )
        .get(actor.workspaceId, scopeId, purpose, cut.cutDigest);
      return { cut, dependencyRevision: head.revision };
    });
  }

  reserve(actor, cmd, bytes) {
    const { scopeId, purpose, caseCoverageId, expectedDependencyRevision, plannedPublicationId } = cmd.payload;
    if (actor.scopeId !== scopeId || !this.assigned(actor)) throw new ApiError(404, 'NOT_FOUND');
    requireReportSpace(this.db);
    const plan = this.#inputs.venueResults.plans.get(scopeId);
    const { cut, dependencyRevision } = this.input(actor, scopeId, purpose, caseCoverageId);
    if (expectedDependencyRevision !== dependencyRevision) throw new ApiError(409, 'CANDIDATE_DEPENDENCIES_CHANGED');
    checkResultCases(cut);
    if (purpose !== 'LIVE_INFORMATION') {
      if (!cut.qualification) throw new ApiError(503, 'FORMAL_RESULT_CAPABILITY_UNAVAILABLE');
      if (cut.sources.length !== cut.inputSubmissionIds.length)
        throw new ApiError(409, 'QUALIFICATION_VENUE_INPUT_INCOMPLETE');
    }
    const { workspaceId, meetId, scopeDigest, principalId, personId } = actor;
    if (
      this.db
        .prepare('SELECT 1 FROM candidate_reservations WHERE workspace=? AND (candidate=? OR publication=?)')
        .get(workspaceId, cmd.targetId, plannedPublicationId)
    )
      throw new ApiError(409, 'PUBLICATION_RESERVATION_CONFLICT');
    const series = this.db
      .prepare(
        `INSERT INTO result_publication_series VALUES(?,?,1,0)
      ON CONFLICT(workspace,scope) DO UPDATE SET last_edition=last_edition+1
      RETURNING CAST(last_edition AS TEXT) AS edition, CAST(publication_revision AS TEXT) AS publicationRevision`,
      )
      .get(workspaceId, scopeId);
    const deps = [
      ...plan.basis,
      cut.receipt.dependency,
      { kind: 'LIFECYCLE', id: scopeId, revision: dependencyRevision, digest: cut.caseReview.digest },
      { kind: 'ROSTER', id: scopeId, revision: dependencyRevision, digest: cut.registerDigest },
      {
        kind: 'PUBLICATION_POLICY',
        id: cut.procedure.policyId,
        revision: dependencyRevision,
        digest: cut.procedure.policyDigest,
      },
      { kind: 'PROCEDURE_POLICY', id: scopeId, revision: dependencyRevision, digest: cut.procedure.procedureDigest },
    ];
    for (const source of cut.sources)
      if (source.submissionId) {
        const edition = this.#inputs.venueResults.get(actor, source.submissionId);
        deps.push({
          kind: 'ASSESSMENT',
          id: edition.submissionId,
          revision: edition.sourceRevision,
          digest: edition.manifestDigest,
        });
      }
    const job = randomUUID();
    this.db
      .prepare('INSERT INTO candidate_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        job,
        cmd.commandId,
        workspaceId,
        meetId,
        scopeId,
        scopeDigest,
        principalId,
        personId ?? null,
        cmd.targetId,
        plannedPublicationId,
        BigInt(series.edition),
        series.publicationRevision,
        dependencyRevision,
        JSON.stringify(cut),
        JSON.stringify(deps),
        rendererFor(cut).digest,
        bytes,
      );
    this.db.prepare("INSERT INTO candidate_job_status VALUES(?,'QUEUED',1,0,NULL,NULL)").run(job);
    return resourceRef('jobs', job);
  }

  #findOwned(actor, kind, id) {
    if (!this.available || actor.permission !== 'candidate-preparer' || actor.prepareCandidates !== true)
      return undefined;
    const field = kind === 'jobs' ? 'job' : 'candidate';
    const row = this.db
      .prepare(
        `SELECT r.job,r.command,r.candidate,r.publication,r.renderer,r.cut,CAST(r.edition AS TEXT) AS edition,s.state,CAST(s.revision AS TEXT) AS job_revision,
      CAST(s.attempt AS TEXT) AS attempt,s.problem,c.record FROM candidate_reservations r JOIN candidate_job_status s ON s.job=r.job
      LEFT JOIN result_candidates c ON c.job=r.job WHERE r.${field}=? AND r.workspace=? AND r.meet=? AND r.scope=? AND r.scope_digest=? AND r.principal=? AND r.person IS ?`,
      )
      .get(
        id,
        actor.workspaceId,
        actor.meetId,
        actor.scopeId,
        actor.scopeDigest,
        actor.principalId,
        actor.personId ?? null,
      );
    return kind === 'jobs' || row?.record ? row : undefined;
  }

  owned(actor, kind, id) {
    const row = this.#findOwned(actor, kind, id);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    return row;
  }

  progress(actor, id) {
    const r = this.owned(actor, 'jobs', id),
      cut = JSON.parse(r.cut);
    const job = validateRecord('JobRecord', {
      jobId: id,
      commandId: r.command,
      state: r.state,
      inputDigest: cut.cutDigest,
      bundleDigest: r.renderer,
      resultRef: r.record ? resourceRef('result-candidates', r.candidate) : null,
      problem: r.problem ? JSON.parse(r.problem) : null,
      attempt: r.attempt,
    });
    return {
      job,
      jobRevision: r.job_revision,
      candidateId: r.candidate,
      plannedPublicationId: r.publication,
      plannedEdition: r.edition,
    };
  }
  queue(actor, id) {
    const progress = this.progress(actor, id);
    const review = { progress, requestedByPersonId: actor.personId ?? null, predecessor: null };
    if (progress.job.state !== 'QUEUED') return review;
    // Use the same ordering as the one office report worker. Only the caller's own assignment may be disclosed.
    const prior = this.db
      .prepare(
        `SELECT r.job FROM candidate_reservations r JOIN candidate_job_status s ON s.job=r.job
        WHERE r.rowid < (SELECT rowid FROM candidate_reservations WHERE job=?)
          AND s.state IN ('QUEUED','RUNNING') ORDER BY r.rowid LIMIT 1`,
      )
      .get(id);
    if (!prior) return review;
    const assigned = this.#findOwned(actor, 'jobs', prior.job);
    if (!assigned) return { ...review, predecessor: { access: 'OTHER_ASSIGNMENT' } };
    const { parts } = this.db
      .prepare('SELECT CAST(COUNT(*) AS TEXT) AS parts FROM candidate_artifact_chunks WHERE job=?')
      .get(prior.job);
    return {
      ...review,
      predecessor: {
        access: 'ASSIGNED',
        jobId: prior.job,
        jobRevision: assigned.job_revision,
        recordedState: assigned.state,
        requestedByPersonId: review.requestedByPersonId,
        persistedParts: parts,
      },
    };
  }
  get(actor, kind, id) {
    return kind === 'jobs' ? this.progress(actor, id).job : JSON.parse(this.owned(actor, kind, id).record);
  }
  list(actor, kind, after, limit) {
    if (!this.available || actor.prepareCandidates !== true) return [];
    const field = kind === 'jobs' ? 'job' : 'candidate';
    return this.db
      .prepare(
        `SELECT r.${field} AS id FROM candidate_reservations r
      ${kind === 'jobs' ? '' : 'JOIN result_candidates c ON c.job=r.job'} WHERE r.workspace=? AND r.meet=? AND r.scope=?
      AND r.scope_digest=? AND r.principal=? AND r.person IS ? AND r.${field}>? ORDER BY r.${field} LIMIT ?`,
      )
      .all(
        actor.workspaceId,
        actor.meetId,
        actor.scopeId,
        actor.scopeDigest,
        actor.principalId,
        actor.personId ?? null,
        after ?? '',
        limit,
      )
      .map((r) => r.id);
  }
  document(actor, id) {
    const r = this.owned(actor, 'result-candidates', id);
    return { size: Number(JSON.parse(r.record).artifacts[0].sizeBytes), chunks: candidateChunks(this.db, r.job) };
  }
  cancel(actor, cmd, bytes) {
    if (cmd.payload.duplicateOf) throw new ApiError(422, 'ARCHIVED_INPUT_JOB_REQUIRED');
    const { jobId, expectedJobRevision } = cmd.payload;
    if (cmd.targetId !== jobId) throw new ApiError(422, 'JOB_ID_MISMATCH');
    const r = this.owned(actor, 'jobs', jobId);
    if (r.job_revision !== expectedJobRevision) throw new ApiError(409, 'JOB_REVISION_CHANGED');
    if (['RUNNING', 'QUEUED'].includes(r.state)) {
      this.db.prepare('DELETE FROM candidate_artifact_chunks WHERE job=?').run(jobId);
      this.db
        .prepare("UPDATE candidate_job_status SET state='CANCELLED',revision=revision+1,cancellation=? WHERE job=?")
        .run(bytes, jobId);
      // Recheck after the enclosing command transaction has committed.
      if (this.renderTask?.job === jobId) {
        setImmediate(() => {
          if (!this.closed && this.renderTask?.job === jobId && this.owned(actor, 'jobs', jobId).state === 'CANCELLED')
            void this.renderTask.worker.terminate();
        });
      }
    }
    return resourceRef('jobs', jobId);
  }

  schedule() {
    if (this.closed || this.running || this.#inputs.config.mode !== 'ACTIVE') return;
    this.running = true;
    this.timer = setImmediate(async () => {
      let jobId;
      try {
        while (!this.closed) {
          jobId = undefined;
          const r = this.db
            .prepare(
              `SELECT r.job,r.workspace,r.scope,r.candidate,r.publication,r.cut,r.dependencies,r.principal,r.person,r.renderer,
              r.publication_revision,r.dependency_revision,CAST(r.edition AS TEXT) AS edition FROM candidate_reservations r
            JOIN candidate_job_status s ON s.job=r.job WHERE s.state IN ('QUEUED','RUNNING') ORDER BY r.rowid LIMIT 1`,
            )
            .get();
          if (!r) break;
          jobId = r.job;
          try {
            await this.render(r);
          } catch (error) {
            if (this.closed) break;
            if (this.db.prepare('SELECT state FROM candidate_job_status WHERE job=?').get(r.job).state === 'CANCELLED')
              continue;
            writeTransaction(this.db, () => {
              this.db.prepare('DELETE FROM candidate_artifact_chunks WHERE job=?').run(r.job);
              this.db
                .prepare("UPDATE candidate_job_status SET state='FAILED',revision=revision+1,problem=? WHERE job=?")
                .run(JSON.stringify(problem(error).body), r.job);
            });
          }
        }
      } catch (error) {
        if (jobId && problem(error).body.code === 'STORAGE_FAULT') {
          console.error(`STORAGE_FAULT: Could not persist candidate job state for ${jobId}:`, error.message);
        } else {
          console.error('Could not persist candidate job state:', error.message);
        }
      } finally {
        this.running = false;
      }
    });
  }

  async render(r) {
    const cut = JSON.parse(r.cut);
    const { digest: renderer } = rendererFor(cut);
    if (r.renderer !== renderer) throw new ApiError(409, 'RESERVED_RENDERER_UNAVAILABLE');
    requireReportSpace(this.db);
    writeTransaction(this.db, () => {
      this.db.prepare('DELETE FROM candidate_artifact_chunks WHERE job=?').run(r.job);
      this.db
        .prepare("UPDATE candidate_job_status SET state='RUNNING',attempt=attempt+1,revision=revision+1 WHERE job=?")
        .run(r.job);
    });
    const insert = this.db.prepare('INSERT INTO candidate_artifact_chunks VALUES(?,?,?)');
    const status = this.db.prepare('SELECT state FROM candidate_job_status WHERE job=?');
    const hash = createHash('sha256');
    let size = 0,
      ordinal = 0;
    const worker = new Worker(new URL('../../candidate-render-worker.mjs', import.meta.url), {
      workerData: { database: this.db.location(), reservation: r },
    });
    let finished = false;
    try {
      for await (const [message] of on(worker, 'message', { close: ['exit'] })) {
        if (this.closed || status.get(r.job).state !== 'RUNNING') return;
        if (message.ready) {
          // Cancellation can terminate the worker once its module imports have finished.
          this.renderTask = { job: r.job, worker };
          worker.postMessage('render');
          continue;
        }
        if (message.problem) {
          const { status, body } = message.problem;
          throw new ApiError(status, body.code, body.message);
        }
        if (message.done) {
          finished = true;
          continue;
        }
        const bytes = Buffer.from(message.segment);
        requireReportSpace(this.db, bytes.length);
        insert.run(r.job, ordinal++, bytes);
        hash.update(bytes);
        size += bytes.length;
        worker.postMessage('persisted');
      }
    } finally {
      if (worker.threadId !== -1) await worker.terminate();
      this.renderTask = null;
    }
    if (this.closed || status.get(r.job).state !== 'RUNNING') return;
    if (!finished) throw new ApiError(503, 'CANDIDATE_RENDERER_EXITED');
    const artifact = {
      digest: 'sha256:' + hash.digest('hex'),
      sizeBytes: String(size),
      mediaType,
      rendererDigest: renderer,
    };
    const fields = {
      schemaVersion: '3.0',
      candidateId: r.candidate,
      workspaceId: r.workspace,
      scopeId: r.scope,
      expectedPublicationRevision: r.publication_revision,
      dependencyRevision: r.dependency_revision,
      dependencies: JSON.parse(r.dependencies),
      technicalCompleteness: cut.inputSubmissionIds.length === cut.sources.length ? 'RECONCILED' : 'INCOMPLETE',
      result: {
        form: cut.qualification ? 'ADJUDICATED_INDIVIDUAL_QUALIFICATION' : 'VENUE_REPORTED_INFORMATION',
        ...(cut.qualification && cut.procedure.resultRelease
          ? {
              rankingPolicyDigest: cut.qualification.digest,
              resultRelease: cut.procedure.resultRelease,
            }
          : {
              ...(cut.qualification ? { rankingPolicy: cut.qualification } : {}),
              preparedBy: { principalId: r.principal, personId: r.person },
              caseReview: cut.caseReview,
            }),
        ...(cut.purpose === 'PRELIMINARY_RESULTS' && {
          protestPending: cut.caseReview.unresolvedProtests !== '0',
          applicationPending: cut.caseReview.applicationPending !== '0',
        }),
        plannedEdition: r.edition,
        sourceCutDigest: cut.cutDigest,
        inputSubmissionIds: cut.inputSubmissionIds,
      },
      artifacts: [artifact],
      plannedPublicationId: r.publication,
      publicationPurpose: cut.purpose,
      caseCoverageDigest: cut.receipt.dependency.digest,
      procedurePolicyDigest: cut.procedure.policyDigest,
    };
    const candidate = validateRecord('ResultCandidate', { ...fields, candidateDigest: digest(fields) });
    writeTransaction(this.db, () => {
      const record = JSON.stringify(candidate);
      requireReportSpace(this.db, Buffer.byteLength(record));
      this.db.prepare('INSERT INTO result_candidates VALUES(?,?)').run(r.job, record);
      this.db.prepare("UPDATE candidate_job_status SET state='SUCCEEDED',revision=revision+1 WHERE job=?").run(r.job);
    });
  }
  close() {
    this.closed = true;
    clearImmediate(this.timer);
    void this.renderTask?.worker.terminate();
  }
}
