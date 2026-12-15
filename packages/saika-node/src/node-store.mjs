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
import { recordPublicationPosting } from './publication-posting.mjs';
import { NativePublicationReader } from './publication-source.mjs';
import { ReceiptCoverage } from './receipt-coverage.mjs';
import { ResultCandidates } from './result-candidates.mjs';
import { ScheduleProposals } from './schedule-proposals.mjs';
import { ScheduledRuns } from './scheduled-runs.mjs';
import { TechnicalMeetings } from './technical-meetings.mjs';
import { openVenueAuthorityFence } from './venue-authority-fence.mjs';
import { VenueResults } from './venue-results.mjs';
import { VenueStore } from './venue-sync/store.mjs';
import { ApiError, problem, readCommand, resourceRef } from './wire.mjs';
import { acquireWriterLease } from './writer-lease.mjs';

const operationsByPermission = {
  'result-reviewer': ['ApproveCandidate'],
  'result-publisher': ['IssuePreliminaryResults', 'CertifyFinalResults', 'RecordOfficialPosting'],
  'venue-result-submitter': ['SubmitVenueResult', 'ImportManualEvidence', 'CancelJob', 'SubmitCaptureSeal'],
  'candidate-preparer': ['CreateResultCandidate', 'CancelJob'],
  cashier: ['RecordFeeMovement'],
  'meet-custodian': ['CloseMeet'],
  'evidence-custodian': ['HoldEvidence', 'ReleaseEvidenceHold'],
  'report-official': ['GenerateOfficialsReport', 'RecordReportDispatch'],
  'meeting-recorder': ['RecordTechnicalMeeting'],
  'schedule-organizer': ['ProposeScheduleChange', 'ChangeRunLifecycle'],
  'procedure-official': [
    'ConfirmAdvancement',
    'RecordConflictDeclaration',
    'ResolveConflictDeclaration',
    'RecordConsultation',
    'RecordDecisionNotice',
    'RecordDecisionApplication',
    'ConfirmDecisionApplication',
    'RouteCase',
    'LinkCases',
    'ReferToExternalAuthority',
    'CloseProcedureCase',
    'FreezeCaseRecord',
    'ConstitutePanel',
    'ReplacePanelMember',
    'DraftDecision',
    'OpenDeliberation',
    'RecordBallot',
    'CloseBallot',
    'RecordCastingVote',
    'IssueDecision',
    'VerifyExternalDecision',
  ],
  'evidence-submitter': ['BeginBlobUpload', 'CompleteBlobUpload'],
  'authority-registrar': [
    'ConfirmReceiptCoverage',
    'ConfirmRuleManifest',
    'RegisterAuthorityPolicy',
    'RegisterProcedureBundle',
    'RegisterOfficialAppointment',
    'EndOfficialAppointment',
    'RecordDelegation',
  ],
  'case-clerk': ['RecordCaseReceipt', 'RecordAppealReceipt', 'RecordPartySubmission', 'RecordExternalDecisionEvidence'],
};

// Original filings and their exhibits can still be collected at an isolated desk.
const localFilingCommands = new Set([
  ...operationsByPermission['case-clerk'],
  ...operationsByPermission['evidence-submitter'],
]);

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
    return operations.some((op) => !localFilingCommands.has(op)) && this.#authorityHold()
      ? operations.filter((op) => localFilingCommands.has(op))
      : operations;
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
    if (this.config.mode !== 'ACTIVE' || (principal.permission === 'meet-custodian' && !this.config.meetCloseout))
      return [];
    const operations = operationsByPermission[principal.permission] ?? [];
    if (principal.permission === 'schedule-organizer' && !this.scheduledRuns.available)
      return ['ProposeScheduleChange'];
    if (['result-reviewer', 'result-publisher'].includes(principal.permission))
      return this.certification.assigned(principal) ? operations : [];
    if (principal.permission === 'candidate-preparer') {
      if (this.candidates.assigned(principal)) return operations;
      return this.candidates.list(principal, 'jobs', null, 1).length ? ['CancelJob'] : [];
    }
    if (principal.permission === 'venue-result-submitter') {
      if (!this.venueResults.assigned(principal, principal.scopeId)) return [];
      return this.collectionSeals.canRecord(principal)
        ? operations
        : operations.filter((op) => op !== 'SubmitCaptureSeal');
    }
    if (principal.permission === 'procedure-official') {
      const { nodeId, ownerEpoch } = this.config;
      return operations.filter((operation) => {
        if (
          [
            'DraftDecision',
            'IssueDecision',
            'VerifyExternalDecision',
            'ConfirmDecisionApplication',
            'RecordDecisionApplication',
          ].includes(operation) &&
          !(nodeId && ownerEpoch)
        )
          return false;
        return (
          operation !== 'RecordDecisionApplication' ||
          [
            principal.referralOwner,
            principal.manualOutcomeOwner,
            this.deliberations.exhibitionClocks && principal.exhibitionClockOwner,
            principal.stayOwner,
            principal.appealDispositionOwner,
            principal.admissibilityOwner,
            principal.reconsiderationOwner,
          ].some((binding) => binding && binding.nodeId === nodeId && binding.epoch === ownerEpoch)
        );
      });
    }
    if (principal.permission !== 'authority-registrar') return operations;
    const now = Date.now();
    return operations.filter(
      (operation) =>
        (operation !== 'ConfirmReceiptCoverage' || this.coverage.registers.size > 0) &&
        principal.authorityApprovals.some(
          (pin) =>
            pin &&
            !pin.revokedAt &&
            pin.operation === operation &&
            pin.workspaceId === principal.workspaceId &&
            pin.meetId === principal.meetId &&
            pin.principalId === principal.principalId &&
            Date.parse(pin.validFrom) <= now &&
            now < Date.parse(pin.validUntil),
        ),
    );
  }

  result(principal, id) {
    const row = this.db
      .prepare('SELECT result FROM commands WHERE id=? AND principal=?')
      .get(id, principal.principalId);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    const { result } = JSON.parse(row.result);
    if (!operationsByPermission[principal.permission]?.includes(result.operation)) throw new ApiError(404, 'NOT_FOUND');
    this.checkResultAccess(principal, result);
    return result;
  }

  checkResultAccess(principal, result) {
    if (['result-reviewer', 'result-publisher'].includes(principal.permission))
      this.certification.get(principal, result.resultRef.kind, result.resultRef.id);
    if (principal.permission === 'candidate-preparer') this.candidates.get(principal, 'jobs', result.resultRef.id);
    if (
      principal.permission === 'venue-result-submitter' &&
      ['ImportManualEvidence', 'CancelJob'].includes(result.operation) &&
      (result.resultRef || result.problem?.code === 'INVALID_ARCHIVE_RESULT_MAP')
    )
      this.archivedInputs.get(principal, 'jobs', result.resultRef?.id ?? result.targetId);
    if (result.operation === 'SubmitCaptureSeal' && result.resultRef)
      this.collectionSeals.get(principal, result.resultRef.id);
    if (result.operation === 'SubmitVenueResult') this.venueResults.get(principal, result.targetId);
    if (result.operation === 'ConfirmReceiptCoverage') this.coverage.get(principal, result.targetId);
    if (principal.permission === 'report-official') {
      if (!result.resultRef) throw new ApiError(404, 'NOT_FOUND');
      this.reports.get(principal, result.resultRef.kind, result.resultRef.id);
    }
    if (principal.permission === 'cashier') this.fees.get(principal, result.resultRef.id);
    if (principal.permission === 'meet-custodian') this.meetCloseout.get(principal, result.targetId);
    if (principal.permission === 'evidence-custodian') this.blobs.holds.get(principal, result.targetId);
    if (principal.permission === 'schedule-organizer') {
      if (result.operation === 'ChangeRunLifecycle') this.scheduledRuns.read(principal, result.targetId);
      else this.scheduleProposals.get(principal, result.targetId);
    }
    if (principal.permission === 'meeting-recorder') this.meetings.get(principal, result.targetId);
    if (principal.permission === 'procedure-official') {
      if (!result.resultRef) throw new ApiError(404, 'NOT_FOUND');
      const { kind, id } = result.resultRef;
      this.deliberations.get(this.config.workspaceId, principal, kind, id);
    }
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
    const queueReceipt = fromRequest && cmd.operation === 'RecordCaseReceipt';
    if (fromRequest && !queueReceipt) principal = currentPrincipal();
    const { workspaceId } = this.config;
    if (cmd.workspaceId !== workspaceId) throw new ApiError(404, 'NOT_FOUND');
    if (!this.#enrolledCommands(principal).includes(cmd.operation)) throw new ApiError(503, 'CAPABILITY_UNAVAILABLE');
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
          if (
            !['principalId', 'personId', 'permission', 'workspaceId', 'meetId'].every(
              (key) => actor[key] === principal[key],
            )
          )
            throw new ApiError(412, 'PRINCIPAL_CHANGED');
          return this.#commitCommand(actor, cmd, bytes, { groupedReceipt: true });
        },
      });
      if (this.#receipts.length === 64) this.#flushReceipts();
      else this.#receiptTimer ??= setTimeout(() => this.#flushReceipts(), this.#receiptDelayMs);
      return pending.promise;
    }
    this.#flushReceipts();
    const prepareCloseout = cmd.operation === 'CloseMeet';
    const prepareImport = cmd.operation === 'ImportManualEvidence' && !cmd.payload.equivalenceReview;
    const needsPreparation =
      (prepareCloseout || prepareImport) && !this.db.prepare('SELECT 1 FROM commands WHERE id=?').get(cmd.commandId);
    if (needsPreparation) {
      const hold = this.#authorityHold();
      if (hold) throw hold;
      if (Date.parse(cmd.expiresAt) <= Date.now()) throw new ApiError(410, 'COMMAND_EXPIRED');
    }
    if (needsPreparation && prepareCloseout) {
      return this.meetCloseout.prepare(principal, cmd).then((closeout) => {
        const actor = currentPrincipal();
        if (
          ![
            'principalId',
            'workspaceId',
            'meetId',
            'permission',
            'personId',
            'appointmentId',
            'appointmentGeneration',
          ].every((k) => actor[k] === principal[k])
        )
          throw new ApiError(403, 'MEET_CUSTODIAN_MANDATE_REQUIRED');
        return this.#commitCommand(actor, cmd, bytes, { closeout });
      });
    }
    if (needsPreparation && prepareImport) {
      return this.archivedInputs.prepare(principal, cmd).then((decoded) => {
        const actor = currentPrincipal();
        if (
          ![
            'principalId',
            'workspaceId',
            'meetId',
            'scopeId',
            'venueId',
            'sourceEpoch',
            'personId',
            'appointmentId',
            'appointmentGeneration',
          ].every((field) => actor[field] === principal[field]) ||
          !this.supportedCommands(actor).includes(cmd.operation)
        )
          throw new ApiError(403, 'ARCHIVE_IMPORT_MANDATE_REQUIRED');
        return this.#commitCommand(actor, cmd, bytes, { decoded });
      });
    }
    if (
      ['ApproveCandidate', 'IssuePreliminaryResults', 'CertifyFinalResults', 'RecordOfficialPosting'].includes(
        cmd.operation,
      )
    )
      return withEnrollmentGrants(this.config.grants, (grants) => {
        this.certification.checkGrant(principal, grants);
        return this.#commitCommand(principal, cmd, bytes, { grants });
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

  #commitCommand(principal, cmd, bytes, { grants, decoded, closeout, groupedReceipt = false } = {}) {
    const { workspaceId, meetId, uploadLifetimeMs } = this.config;
    const digest = createHash('sha256').update(canonicalizeWireJson(bytes)).digest('hex');
    const measurement =
      cmd.operation === 'CompleteBlobUpload'
        ? this.blobs.measure(workspaceId, principal.principalId, cmd.payload)
        : undefined;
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
      if (!localFilingCommands.has(cmd.operation)) {
        const hold = this.#authorityHold();
        if (hold) throw hold;
      }
      if (Date.parse(cmd.expiresAt) <= Date.now()) throw new ApiError(410, 'COMMAND_EXPIRED');
      let ref;
      if (cmd.operation === 'CloseMeet') {
        ref = this.meetCloseout.record(principal, cmd, closeout);
      } else if (cmd.operation === 'RecordOfficialPosting') {
        ref = recordPublicationPosting(this, principal, cmd);
      } else if (['ApproveCandidate', 'IssuePreliminaryResults', 'CertifyFinalResults'].includes(cmd.operation)) {
        ref = this.certification.apply(principal, cmd, bytes, grants);
      } else if (cmd.operation === 'CreateResultCandidate') {
        ref = this.candidates.reserve(principal, cmd, bytes);
      } else if (cmd.operation === 'ImportManualEvidence') {
        ref = cmd.payload.equivalenceReview
          ? this.archivedInputs.reviewEquivalence(principal, cmd)
          : this.archivedInputs.import(principal, cmd, bytes, decoded);
      } else if (cmd.operation === 'CancelJob' && principal.permission === 'venue-result-submitter') {
        ref = this.archivedInputs.cancel(principal, cmd, bytes);
      } else if (cmd.operation === 'CancelJob') {
        ref = this.candidates.cancel(principal, cmd, bytes);
      } else if (cmd.operation === 'SubmitCaptureSeal') {
        ref = this.collectionSeals.record(principal, cmd, bytes);
      } else if (cmd.operation === 'SubmitVenueResult') {
        ref = this.venueResults.record(principal, cmd, bytes);
      } else if (principal.permission === 'cashier') {
        ref = this.fees.record(principal, cmd, bytes);
      } else if (principal.permission === 'evidence-custodian') {
        ref = this.blobs.holds.apply(principal, cmd, bytes, this.blobs);
      } else if (principal.permission === 'report-official') {
        ref =
          cmd.operation === 'GenerateOfficialsReport'
            ? this.reports.generate(principal, cmd)
            : this.reports.dispatch(principal, cmd);
      } else if (principal.permission === 'schedule-organizer') {
        ref =
          cmd.operation === 'ChangeRunLifecycle'
            ? this.scheduledRuns.change(principal, cmd, bytes)
            : this.scheduleProposals.record(principal, cmd, bytes);
      } else if (principal.permission === 'meeting-recorder') {
        ref = this.meetings.record(principal, cmd, bytes);
      } else if (principal.permission === 'procedure-official') {
        ref = this.deliberations.apply(workspaceId, principal, cmd, bytes);
      } else if (cmd.operation === 'ConfirmReceiptCoverage') {
        ref = this.coverage.record(principal, cmd, bytes);
      } else if (principal.permission === 'authority-registrar') {
        ref = this.authority.apply(workspaceId, principal, cmd, bytes);
      } else if (['RecordPartySubmission', 'RecordExternalDecisionEvidence'].includes(cmd.operation)) {
        ref = this.entries.append(workspaceId, principal, cmd, bytes);
      } else if (cmd.operation === 'RecordAppealReceipt') {
        const { targetDecisionId, grounds, ...receipt } = cmd.payload;
        this.cases.receive(
          workspaceId,
          principal,
          { ...receipt, caseKind: 'APPEAL', facts: grounds, appealedDecisionId: targetDecisionId },
          bytes,
        );
        ref = resourceRef('cases', receipt.caseId);
      } else if (cmd.operation === 'RecordCaseReceipt') {
        this.cases.receive(workspaceId, principal, cmd.payload, bytes);
        ref = resourceRef('cases', cmd.payload.caseId);
      } else if (cmd.operation === 'BeginBlobUpload') {
        if (cmd.payload.scope.meetId !== meetId) throw new ApiError(403, 'SCOPE_DENIED');
        this.blobs.begin(
          workspaceId,
          principal.principalId,
          cmd.payload,
          new Date(Date.now() + uploadLifetimeMs).toISOString(),
        );
      } else {
        this.blobs.complete(workspaceId, principal.principalId, cmd.payload, measurement);
      }
      const result = {
        commandId: cmd.commandId,
        operation: cmd.operation,
        targetId: cmd.targetId,
        phase: 'COMMITTED',
        resultRef: ref ?? resourceRef('blob-uploads', cmd.payload.uploadId),
        replayed: false,
      };
      this.certification.reviewAfterCommand(principal, cmd);
      this.venue?.recordCommand(cmd, ref);
      save(200, result);
      finish();
      if (cmd.operation === 'CreateResultCandidate') this.candidates.schedule();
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
