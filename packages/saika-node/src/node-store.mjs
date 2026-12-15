// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';

import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { ArchivedCollectionSeals } from './archive-collection-seals.mjs';
import { ArchivedResultInputs } from './archived-result-inputs.mjs';
import { AuthorityRegistry } from './authority-registry.mjs';
import { BlobStore } from './blob-store.mjs';
import { CaseEntries } from './case-entries.mjs';
import { CaseStore } from './case-store.mjs';
import { DeliberationStore } from './deliberation.mjs';
import { withEnrollmentGrants } from './enrollment.mjs';
import { openExhibitionClocks } from './exhibition-timing.mjs';
import { FeeRegister } from './fee-register.mjs';
import { FinalCertification } from './final-certification.mjs';
import { checkLedgerFile, openLedger } from './ledger-format.mjs';
import { localLedgerPath } from './ledger-location.mjs';
import { hasTable } from './ledger-transaction.mjs';
import { MeetCloseout } from './meet-closeout.mjs';
import { OfficialsReports } from './officials-reports.mjs';
import { NativePublicationReader } from './publication-source.mjs';
import { ReceiptCoverage } from './receipt-coverage.mjs';
import { ResultCandidates } from './result-candidates.mjs';
import { batchedOperations, commandOf, roleOf } from './roles.mjs';
import { ScheduleProposals } from './schedule-proposals.mjs';
import { ScheduledRuns } from './scheduled-runs.mjs';
import { TechnicalMeetings } from './technical-meetings.mjs';
import { openVenueAuthorityFence } from './venue-authority-fence.mjs';
import { VenueResults } from './venue-results.mjs';
import { VenueStore } from './venue-sync/store.mjs';
import { ApiError, problem, readCommand } from './wire.mjs';
import { acquireWriterLease } from './writer-lease.mjs';

export class NodeStore {
  #receipts = [];
  #findCommand;
  #saveCommand;
  #receiptBytes = 0;
  #receiptTimer;
  #receiptDelayMs = 0;
  #filingBucket = -1;
  #bucketCount = 0;
  #checkpointState;
  #checkpointWorker;
  #localIdentityConflict;
  #authorityFence;

  constructor(config) {
    config = { ...config, database: localLedgerPath(config.database) };
    this.config = config;
    checkLedgerFile(config);
    this.lease = config.mode === 'ACTIVE' ? acquireWriterLease(config.database) : null;
    try {
      this.db = openLedger(config, (db, readOnly) => {
        this.meetCloseout = new MeetCloseout(db, config);
        this.cases = new CaseStore(db, { readOnly });
        this.blobs = new BlobStore(db, {
          readOnly,
          quotaBytes: config.blobQuotaBytes,
          ownerQuotaBytes: config.blobOwnerQuotaBytes,
        });
        this.venueResults = new VenueResults(db, this.blobs, config, (edition, entries, actor) => {
          this.deliberations.recordEntryApplications(edition, entries, actor);
          this.archivedInputs.filed(edition, entries);
          this.certification.venueChanged(edition);
        });
        this.archivedInputs = new ArchivedResultInputs(db, this.venueResults, readOnly, config.archiveQuarantineLimits);
        this.coverage = new ReceiptCoverage(db, this.blobs, config);
        this.candidates = new ResultCandidates(db, this, readOnly);
        this.certification = new FinalCertification(this, db, readOnly);
        this.fees = new FeeRegister(db, this.blobs, readOnly);
        this.meetings = new TechnicalMeetings(db, this.blobs, readOnly);
        this.scheduledRuns = new ScheduledRuns(db, config, readOnly);
        this.collectionSeals = new ArchivedCollectionSeals(db, this.venueResults, readOnly);
        this.scheduleProposals = new ScheduleProposals(db, this.blobs, readOnly);
        this.authority = new AuthorityRegistry(db, { readOnly, blobs: this.blobs });
        this.entries = new CaseEntries(db, { readOnly, cases: this.cases, blobs: this.blobs });
        this.reports = new OfficialsReports(db, this.entries, this.blobs, readOnly);
        this.deliberations = new DeliberationStore(db, {
          venueResults: this.venueResults,
          exhibitionClocks: openExhibitionClocks(db, config, readOnly),
          scheduledRuns: this.scheduledRuns,
          entries: this.entries,
          blobs: this.blobs,
          readOnly,
          resolvePolicy: (workspace, meet, policyId) => this.authority.resolvePolicy(workspace, meet, policyId),
          ownerNodeId: config.nodeId,
          ownerEpoch: config.ownerEpoch,
          onCaseRevision: (marker) => {
            if (this.venue?.sending) this.venue.enqueue(marker);
          },
        });
        if (!readOnly && config.venueSync)
          this.venue = new VenueStore(db, config.venueSync, () => this.#flushReceipts(true));
      });
      if (hasTable(this.db, 'venue_identity_conflicts')) {
        this.#localIdentityConflict = this.db.prepare(
          'SELECT 1 FROM venue_identity_conflicts JOIN venue_identities USING(node,epoch) WHERE is_local=1 AND active=1 LIMIT 1',
        );
      }
      if (this.#localIdentityConflict && config.mode === 'ACTIVE') {
        const local = this.db.prepare('SELECT node,epoch FROM venue_identities WHERE is_local=1 AND active=1').get();
        if (local) this.#authorityFence = openVenueAuthorityFence(this.db, config, local);
      }
      if (config.mode === 'ACTIVE') this.published = new NativePublicationReader(config);
      if (this.venue) {
        this.#checkpointState = new Int32Array(new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT));
        const pageBytes = this.db.prepare('PRAGMA page_size').get().page_size;
        this.#checkpointWorker = new Worker(new URL('./office-checkpoint.mjs', import.meta.url), {
          workerData: {
            database: config.database,
            nodeId: config.venueSync.self.id,
            state: this.#checkpointState.buffer,
          },
          execArgv: [],
          resourceLimits: { maxOldGenerationSizeMb: 8, maxYoungGenerationSizeMb: 1, stackSizeMb: 1 },
        });
        this.#checkpointWorker.once('error', (error) => {
          console.error('Receipt ledger checkpoint:', error.message);
          if (this.db.isOpen) this.db.exec('PRAGMA wal_autocheckpoint=1000');
        });
        this.#checkpointWorker.unref();
        // SQLite still checkpoints in the writer if the background reader falls behind.
        this.db.exec('PRAGMA wal_autocheckpoint=' + Math.ceil((256 * 1024 * 1024) / pageBytes));
      }
      this.candidates.schedule();
    } catch (error) {
      this.close();
      throw error;
    }
  }

  supportedCommands(principal) {
    const operations = this.#enrolledCommands(principal);
    // Original filings and their exhibits can still be collected at an isolated desk.
    if (roleOf(principal.permission)?.localFiling || !operations.length || !this.#authorityHold()) return operations;
    return [];
  }

  #authorityHold() {
    if (this.#localIdentityConflict?.get())
      return new ApiError(409, 'VENUE_IDENTITY_CONFLICT', 'Review the conflicting venue enrollment.');
    if (this.#authorityFence && !this.#authorityFence.permits())
      return new ApiError(
        409,
        'VENUE_AUTHORITY_FENCE_REQUIRED',
        'Obtain the independent witness permit for this Node process.',
      );
    return null;
  }

  #enrolledCommands(principal) {
    const role = roleOf(principal.permission);
    if (this.config.mode !== 'ACTIVE' || !role) return [];
    const operations = Object.keys(role.commands);
    return role.available ? role.available(this, principal, operations) : operations;
  }

  result(principal, id) {
    const row = this.db
      .prepare('SELECT result FROM commands WHERE id=? AND principal=?')
      .get(id, principal.principalId);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    const { result } = JSON.parse(row.result);
    if (!commandOf(principal.permission, result.operation)) throw new ApiError(404, 'NOT_FOUND');
    this.checkResultAccess(principal, result);
    return result;
  }

  checkResultAccess(principal, result) {
    commandOf(principal.permission, result.operation)?.resultAccess?.(this, principal, result);
  }

  submit(principal, bytes, currentPrincipal = () => principal) {
    return this.#submit(principal, bytes, currentPrincipal, false);
  }

  submitRequest(principal, bytes, identify) {
    return this.#submit(principal, bytes, identify, true);
  }

  #submit(principal, bytes, currentPrincipal, fromRequest) {
    const cmd = readCommand(bytes);
    // The HTTP handler authenticated before reading the body. Recheck when executing the command.
    const queueReceipt = fromRequest && batchedOperations.has(cmd.operation);
    if (fromRequest && !queueReceipt) principal = currentPrincipal();
    const { workspaceId } = this.config;
    if (cmd.workspaceId !== workspaceId) throw new ApiError(404, 'NOT_FOUND');
    if (!this.#enrolledCommands(principal).includes(cmd.operation)) throw new ApiError(503, 'CAPABILITY_UNAVAILABLE');
    const command = commandOf(principal.permission, cmd.operation);
    if (queueReceipt) {
      if (this.#checkpointState) {
        const now = Math.trunc(performance.now());
        const bucket = Math.floor(now / 250);
        if (bucket !== this.#filingBucket) {
          this.#filingBucket = bucket;
          this.#bucketCount = 0;
        }
        if (++this.#bucketCount > 20) Atomics.store(this.#checkpointState, 0, now);
        Atomics.add(this.#checkpointState, 1, 1);
      }
      if (this.#receiptBytes + bytes.byteLength > 512 * 1024) this.#flushReceipts();
      const pending = Promise.withResolvers();
      this.#receiptBytes += bytes.byteLength;
      this.#receipts.push({
        ...pending,
        file: () => {
          const actor = currentPrincipal();
          if (!command.batch.every((key) => actor[key] === principal[key]))
            throw new ApiError(412, 'PRINCIPAL_CHANGED');
          return this.#commitCommand(actor, cmd, bytes, { groupedReceipt: true });
        },
      });
      if (this.#receipts.length === 64) this.#flushReceipts();
      else this.#receiptTimer ??= setTimeout(() => this.#flushReceipts(), this.#receiptDelayMs);
      return pending.promise;
    }
    this.#flushReceipts();
    const { prepare } = command;
    if (
      prepare &&
      (prepare.when?.(cmd) ?? true) &&
      !this.db.prepare('SELECT 1 FROM commands WHERE id=?').get(cmd.commandId)
    ) {
      const hold = this.#authorityHold();
      if (hold) throw hold;
      if (Date.parse(cmd.expiresAt) <= Date.now()) throw new ApiError(410, 'COMMAND_EXPIRED');
      return prepare.run(this, principal, cmd).then((prepared) => {
        const actor = currentPrincipal();
        if (
          !prepare.rebind.every((field) => actor[field] === principal[field]) ||
          (prepare.recheckCapability && !this.supportedCommands(actor).includes(cmd.operation))
        )
          throw new ApiError(403, prepare.refusal);
        return this.#commitCommand(actor, cmd, bytes, { prepared });
      });
    }
    if (command.enrollmentGrants)
      return withEnrollmentGrants(this.config.grants, (grants) => {
        this.certification.checkGrant(principal, grants);
        return this.#commitCommand(principal, cmd, bytes, { prepared: grants });
      });
    return this.#commitCommand(principal, cmd, bytes);
  }

  #flushReceipts(commitOpenTransaction = false) {
    if (!this.#receipts.length) {
      if (commitOpenTransaction) this.db.exec('COMMIT');
      return;
    }
    clearTimeout(this.#receiptTimer);
    this.#receiptTimer = undefined;
    const requests = this.#receipts;
    this.#receipts = [];
    this.#receiptBytes = 0;
    // A lone clerk can file again on the next event-loop turn. Concurrent desks share a brief commit window.
    this.#receiptDelayMs = requests.length === 1 ? 0 : 8;
    try {
      // A verified incoming delivery already holds the write transaction on this ledger.
      if (!commitOpenTransaction) this.db.exec('BEGIN IMMEDIATE');
      for (const request of requests) {
        try {
          request.result = request.file();
        } catch (error) {
          if (!(error instanceof ApiError) || !this.db.isTransaction) throw error;
          request.error = error;
        }
      }
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
      } catch (rollbackError) {
        error = rollbackError;
      }
      for (const request of requests) request.reject(error);
      if (commitOpenTransaction) throw error;
      return;
    }
    for (const request of requests) {
      if (request.error) request.reject(request.error);
      else request.resolve(request.result);
    }
  }

  #commitCommand(principal, cmd, bytes, { prepared, groupedReceipt = false } = {}) {
    const role = roleOf(principal.permission);
    const command = role.commands[cmd.operation];
    const digest = createHash('sha256').update(canonicalizeWireJson(bytes)).digest('hex');
    if (command.measure) prepared = command.measure(this, principal, cmd);
    this.#saveCommand ??= this.db.prepare('INSERT INTO commands (id,principal,digest,result) VALUES (?, ?, ?, ?)');
    this.#findCommand ??= this.db.prepare('SELECT principal, digest, result FROM commands WHERE id=?');
    const save = (status, result) =>
      this.#saveCommand.run(cmd.commandId, principal.principalId, digest, JSON.stringify({ status, result }));
    this.db.exec(groupedReceipt ? 'SAVEPOINT office_receipt' : 'BEGIN IMMEDIATE');
    let open = true;
    const finish = () => {
      this.db.exec(groupedReceipt ? 'RELEASE office_receipt' : 'COMMIT');
      open = false;
    };
    try {
      const record = this.#findCommand.get(cmd.commandId);
      if (record) {
        if (record.principal !== principal.principalId) throw new ApiError(404, 'NOT_FOUND');
        if (record.digest !== digest) throw new ApiError(409, 'COMMAND_ID_CONFLICT');
        const { status, result } = JSON.parse(record.result);
        this.checkResultAccess(principal, result);
        finish();
        if (result.phase === 'REJECTED') {
          const failure = new ApiError(status, result.problem.code, result.problem.message);
          failure.recordedProblem = result.problem;
          throw failure;
        }
        return { ...result, replayed: true };
      }
      if (!role.localFiling) {
        const hold = this.#authorityHold();
        if (hold) throw hold;
      }
      if (Date.parse(cmd.expiresAt) <= Date.now()) throw new ApiError(410, 'COMMAND_EXPIRED');
      const ref = command.handle(this, principal, cmd, bytes, prepared);
      const result = {
        commandId: cmd.commandId,
        operation: cmd.operation,
        targetId: cmd.targetId,
        phase: 'COMMITTED',
        resultRef: ref,
        replayed: false,
      };
      this.certification.reviewAfterCommand(principal, cmd);
      if (this.venue) command.replicate?.(this.venue, cmd, ref);
      save(200, result);
      finish();
      command.afterCommit?.(this);
      return result;
    } catch (error) {
      try {
        if (error.commitState === true) {
          const failure = problem(error);
          error.recordedProblem = { ...failure.body, commandId: cmd.commandId, targetId: cmd.targetId };
          save(failure.status, {
            commandId: cmd.commandId,
            targetId: cmd.targetId,
            operation: cmd.operation,
            phase: 'REJECTED',
            resultRef: null,
            replayed: false,
            problem: error.recordedProblem,
          });
          finish();
        }
      } finally {
        if (open && this.db.isTransaction)
          this.db.exec(groupedReceipt ? 'ROLLBACK TO office_receipt; RELEASE office_receipt' : 'ROLLBACK');
      }
      throw error;
    }
  }

  close() {
    try {
      this.#flushReceipts();
      this.published?.close();
      this.candidates?.close();
      this.archivedInputs?.reader.close();
      if (this.#checkpointWorker) {
        this.#checkpointWorker.ref();
        this.#checkpointWorker.postMessage('close');
        // close() is synchronous. Keep the writer's lease while the checkpoint connection closes.
        if (Atomics.wait(this.#checkpointState, 2, 0, 5000) === 'timed-out')
          console.error('Receipt ledger checkpoint did not finish within five seconds.');
        this.#checkpointWorker = undefined;
      }
      this.db?.close();
      this.#authorityFence?.stopped?.();
      this.#authorityFence = undefined;
    } finally {
      this.lease?.close();
    }
  }
}
