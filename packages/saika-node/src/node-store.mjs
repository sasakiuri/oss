// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { ArchivedResultInputs } from './archived-result-inputs.mjs';
import { AuthorityRegistry } from './authority-registry.mjs';
import { DeliberationStore } from './deliberation.mjs';
import { CaseEntries } from './case-entries.mjs';
import { ReceiptCoverage } from './receipt-coverage.mjs';
import { CaseStore } from './case-store.mjs';
import { localLedgerPath } from './ledger-location.mjs';
import { checkLedgerFile, openLedger } from './ledger-format.mjs';
import { BlobStore } from './blob-store.mjs';
import { FeeRegister } from './fee-register.mjs';
import { OfficialsReports } from './officials-reports.mjs';
import { ScheduleProposals } from './schedule-proposals.mjs';
import { TechnicalMeetings } from './technical-meetings.mjs';
import { VenueStore } from './venue-sync/store.mjs';
import { withEnrollmentGrants } from './enrollment.mjs';
import { FinalCertification } from './final-certification.mjs';
import { NativePublicationReader } from './publication-source.mjs';
import { ResultCandidates } from './result-candidates.mjs';
import { VenueResults } from './venue-results.mjs';
import { acquireWriterLease } from './writer-lease.mjs';
import { ApiError, problem, readCommand, resourceRef } from './wire.mjs';

const operationsByPermission = {
  'result-reviewer': ['ApproveCandidate'],
  'result-publisher': ['IssuePreliminaryResults', 'CertifyFinalResults'],
  'venue-result-submitter': ['SubmitVenueResult', 'ImportManualEvidence', 'CancelJob'],
  'candidate-preparer': ['CreateResultCandidate', 'CancelJob'],
  cashier: ['RecordFeeMovement'],
  'evidence-custodian': ['HoldEvidence', 'ReleaseEvidenceHold'],
  'report-official': ['GenerateOfficialsReport', 'RecordReportDispatch'],
  'meeting-recorder': ['RecordTechnicalMeeting'],
  'schedule-organizer': ['ProposeScheduleChange'],
  'procedure-official': [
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

export class NodeStore {
  #receipts = [];
  #receiptBytes = 0;
  #receiptTimer;
  #receiptDelayMs = 0;

  constructor(config) {
    config = { ...config, database: localLedgerPath(config.database) };
    this.config = config;
    checkLedgerFile(config);
    this.lease = config.mode === 'ACTIVE' ? acquireWriterLease(config.database) : null;
    try {
      this.db = openLedger(config, (db, readOnly) => {
        this.cases = new CaseStore(db, { readOnly });
        this.blobs = new BlobStore(db, { readOnly, quotaBytes: config.blobQuotaBytes });
        this.venueResults = new VenueResults(db, this.blobs, config, (edition, entries, actor) => {
          this.deliberations.recordEntryApplications(edition, entries, actor);
          this.archivedInputs.filed(edition, entries);
          this.certification.venueChanged(edition);
        });
        this.archivedInputs = new ArchivedResultInputs(db, this.venueResults, readOnly);
        this.coverage = new ReceiptCoverage(db, this.blobs, config);
        this.candidates = new ResultCandidates(db, this, readOnly);
        this.certification = new FinalCertification(this, db, readOnly);
        this.fees = new FeeRegister(db, this.blobs, readOnly);
        this.meetings = new TechnicalMeetings(db, this.blobs, readOnly);
        this.scheduleProposals = new ScheduleProposals(db, this.blobs, readOnly);
        this.authority = new AuthorityRegistry(db, { readOnly, blobs: this.blobs });
        this.entries = new CaseEntries(db, { readOnly, cases: this.cases, blobs: this.blobs });
        this.reports = new OfficialsReports(db, this.entries, this.blobs, readOnly);
        this.deliberations = new DeliberationStore(db, {
          venueResults: this.venueResults,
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
        if (!readOnly && config.venueSync) this.venue = new VenueStore(db, config.venueSync);
      });
      if (config.mode === 'ACTIVE') this.published = new NativePublicationReader(config);
      this.candidates.schedule();
    } catch (error) {
      this.close();
      throw error;
    }
  }

  supportedCommands(principal) {
    if (this.config.mode !== 'ACTIVE') return [];
    const operations = operationsByPermission[principal.permission] ?? [];
    if (['result-reviewer', 'result-publisher'].includes(principal.permission))
      return this.certification.assigned(principal) ? operations : [];
    if (principal.permission === 'candidate-preparer') {
      if (this.candidates.assigned(principal)) return operations;
      return this.candidates.list(principal, 'jobs', null, 1).length ? ['CancelJob'] : [];
    }
    if (principal.permission === 'venue-result-submitter')
      return this.venueResults.assigned(principal, principal.scopeId) ? operations : [];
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
    if (result.operation === 'SubmitVenueResult') this.venueResults.get(principal, result.targetId);
    if (result.operation === 'ConfirmReceiptCoverage') this.coverage.get(principal, result.targetId);
    if (principal.permission === 'report-official') {
      if (!result.resultRef) throw new ApiError(404, 'NOT_FOUND');
      this.reports.get(principal, result.resultRef.kind, result.resultRef.id);
    }
    if (principal.permission === 'cashier') this.fees.get(principal, result.resultRef.id);
    if (principal.permission === 'evidence-custodian') this.blobs.holds.get(principal, result.targetId);
    if (principal.permission === 'schedule-organizer') this.scheduleProposals.get(principal, result.targetId);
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
    if (!this.supportedCommands(principal).includes(cmd.operation)) throw new ApiError(503, 'CAPABILITY_UNAVAILABLE');
    if (queueReceipt) {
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
      if (this.#receipts.length === 32) this.#flushReceipts();
      else this.#receiptTimer ??= setTimeout(() => this.#flushReceipts(), this.#receiptDelayMs);
      return pending.promise;
    }
    this.#flushReceipts();
    if (
      cmd.operation === 'ImportManualEvidence' &&
      !this.db.prepare('SELECT 1 FROM commands WHERE id=?').get(cmd.commandId)
    ) {
      if (Date.parse(cmd.expiresAt) <= Date.now()) throw new ApiError(410, 'COMMAND_EXPIRED');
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
    if (['ApproveCandidate', 'IssuePreliminaryResults', 'CertifyFinalResults'].includes(cmd.operation))
      return withEnrollmentGrants(this.config.grants, (grants) => {
        this.certification.checkGrant(principal, grants);
        return this.#commitCommand(principal, cmd, bytes, { grants });
      });
    return this.#commitCommand(principal, cmd, bytes);
  }

  #flushReceipts() {
    if (!this.#receipts.length) return;
    clearTimeout(this.#receiptTimer);
    this.#receiptTimer = undefined;
    const requests = this.#receipts;
    this.#receipts = [];
    this.#receiptBytes = 0;
    // A lone clerk can file again on the next event-loop turn. Concurrent desks share a brief commit window.
    this.#receiptDelayMs = requests.length === 1 ? 0 : 8;
    try {
      this.db.exec('BEGIN IMMEDIATE');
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
      return;
    }
    for (const request of requests) {
      if (request.error) request.reject(request.error);
      else request.resolve(request.result);
    }
  }

  #commitCommand(principal, cmd, bytes, { grants, decoded, groupedReceipt = false } = {}) {
    const { workspaceId, meetId, uploadLifetimeMs } = this.config;
    const digest = createHash('sha256').update(canonicalizeWireJson(bytes)).digest('hex');
    const measurement =
      cmd.operation === 'CompleteBlobUpload'
        ? this.blobs.measure(workspaceId, principal.principalId, cmd.payload)
        : undefined;
    const save = (status, result) =>
      this.db
        .prepare('INSERT INTO commands (id,principal,digest,result) VALUES (?, ?, ?, ?)')
        .run(cmd.commandId, principal.principalId, digest, JSON.stringify({ status, result }));
    this.db.exec(groupedReceipt ? 'SAVEPOINT office_receipt' : 'BEGIN IMMEDIATE');
    let open = true;
    const finish = () => {
      this.db.exec(groupedReceipt ? 'RELEASE office_receipt' : 'COMMIT');
      open = false;
    };
    try {
      const record = this.db.prepare('SELECT principal, digest, result FROM commands WHERE id=?').get(cmd.commandId);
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
      if (Date.parse(cmd.expiresAt) <= Date.now()) throw new ApiError(410, 'COMMAND_EXPIRED');
      let ref;
      if (['ApproveCandidate', 'IssuePreliminaryResults', 'CertifyFinalResults'].includes(cmd.operation)) {
        ref = this.certification.apply(principal, cmd, bytes, grants);
      } else if (cmd.operation === 'CreateResultCandidate') {
        ref = this.candidates.reserve(principal, cmd, bytes);
      } else if (cmd.operation === 'ImportManualEvidence') {
        ref = this.archivedInputs.import(principal, cmd, bytes, decoded);
      } else if (cmd.operation === 'CancelJob' && principal.permission === 'venue-result-submitter') {
        ref = this.archivedInputs.cancel(principal, cmd, bytes);
      } else if (cmd.operation === 'CancelJob') {
        ref = this.candidates.cancel(principal, cmd, bytes);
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
        ref = this.scheduleProposals.record(principal, cmd, bytes);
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
      this.db?.close();
    } finally {
      this.lease?.close();
    }
  }
}
