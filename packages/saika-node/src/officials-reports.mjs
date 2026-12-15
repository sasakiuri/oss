// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';

import { requireAppointment } from './authority-registry.mjs';
import { authorityPayloadDigest, containsScope } from './procedure-validation.mjs';
import { requireReportSpace } from './report-capacity.mjs';
import { resolveReportPolicy } from './rule-manifest.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

const digest = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const roleFor = { TD: 'TECHNICAL_DELEGATE', JURY_CHAIR: 'JURY_CHAIR' };

function linked(condition) {
  if (!condition) throw new ApiError(409, 'REPORT_LINKS_INCOMPLETE');
}

export class OfficialsReports {
  constructor(db, entries, blobs, readOnly) {
    Object.assign(this, { db, entries, blobs });
    if (!readOnly)
      db.exec(`
      CREATE TABLE IF NOT EXISTS officials_reports (
        workspace TEXT NOT NULL, meet TEXT NOT NULL, id TEXT NOT NULL, principal TEXT NOT NULL,
        person TEXT NOT NULL, appointment TEXT NOT NULL, generation TEXT NOT NULL, payload_digest TEXT NOT NULL, artifact_digest TEXT NOT NULL,
        document BLOB NOT NULL, job TEXT NOT NULL, PRIMARY KEY(workspace,id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS reports_by_author ON officials_reports(workspace,meet,principal,person,appointment,generation,id);
      CREATE TABLE IF NOT EXISTS report_dispatches (
        workspace TEXT NOT NULL, id TEXT NOT NULL, report TEXT NOT NULL, payload_digest TEXT NOT NULL, record TEXT NOT NULL,
        PRIMARY KEY(workspace,id), UNIQUE(workspace,report,payload_digest),
        FOREIGN KEY(workspace,report) REFERENCES officials_reports(workspace,id)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_officials_report_update BEFORE UPDATE ON officials_reports BEGIN SELECT RAISE(ABORT,'Immutable report'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_officials_report_delete BEFORE DELETE ON officials_reports BEGIN SELECT RAISE(ABORT,'Immutable report'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_report_dispatch_update BEFORE UPDATE ON report_dispatches BEGIN SELECT RAISE(ABORT,'Immutable dispatch'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_report_dispatch_delete BEFORE DELETE ON report_dispatches BEGIN SELECT RAISE(ABORT,'Immutable dispatch'); END;`);
    this.available = Boolean(
      db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='officials_reports'").get(),
    );
  }

  mandate(actor, scope, role, operation) {
    const mandate = requireAppointment(this.db, actor, scope, operation, Date.now(), 'REPORT_MANDATE_REQUIRED');
    if (mandate.role !== role) throw new ApiError(403, 'REPORT_MANDATE_REQUIRED');
  }

  caseSummary(workspace, filing, reportKind) {
    const { caseId, receiptNumber, caseKind, caseRevision, caseDigest, lifecycle, admissibility } = filing;
    const records = this.db
      .prepare(
        "SELECT kind,id,record FROM procedure_records WHERE workspace=? AND case_id=? AND kind IN ('decisions','decision-status','notices') ORDER BY id,version",
      )
      .all(workspace, caseId);
    const statuses = new Map(),
      notices = new Map(),
      issued = [];
    for (const { kind, id, record } of records) {
      const value = JSON.parse(record);
      if (kind === 'decisions') issued.push(value);
      if (kind === 'decision-status') statuses.set(id, value);
      if (kind === 'notices') notices.set(id, value);
    }
    const closure = filing.closureRecord ?? null;
    const outstanding = [...(closure?.handover?.outstandingObligations ?? [])];
    if (closure?.handover) outstanding.push(closure.handover.nextAction);
    if (lifecycle !== 'CLOSED') outstanding.push('CASE_' + lifecycle);
    const decisions = issued.map((decision) => {
      const { decisionId, decisionRevision, proposal } = decision;
      const status = statuses.get(decisionId);
      linked(status);
      const service = status.noticeIds.map((id) => {
        const notice = notices.get(id);
        linked(notice?.decisionId === decisionId);
        return { noticeId: id, recordDigest: authorityPayloadDigest(notice), purpose: notice.purpose };
      });
      if (status.reviewStatus !== 'SUPERSEDED') {
        if (status.effectStatus !== 'APPLIED') outstanding.push(decisionId + ':' + status.effectStatus);
        if (status.noticeState !== 'RECIPIENTS_CONFIRMED') outstanding.push(decisionId + ':' + status.noticeState);
        if (['UNDER_APPEAL', 'REVIEW_REQUIRED'].includes(status.reviewStatus))
          outstanding.push(decisionId + ':' + status.reviewStatus);
      }
      return {
        decisionId,
        decisionRevision,
        recordDigest: authorityPayloadDigest(decision),
        ruleRefs: proposal.ruleRefs,
        status,
        notices: service,
      };
    });
    const referrals = this.db
      .prepare(
        "SELECT json_extract(record,'$.referral') AS referral FROM procedure_case_changes WHERE workspace=? AND case_id=? AND json_extract(record,'$.referral.caseRevision')=CAST(revision AS TEXT) ORDER BY revision",
      )
      .all(workspace, caseId)
      .map((row) => JSON.parse(row.referral));
    linked(!filing.decisionHeadId || decisions.some((d) => d.decisionId === filing.decisionHeadId));
    linked(!filing.referral || referrals.some((r) => r.referralId === filing.referral.referralId));
    linked(!closure?.handover || referrals.some((r) => r.referralId === closure.handover.referralId));
    const { received, enteredAt, medium, sourceReceiptNumber, incidentTime, reportedTime, facts, evidenceRefs } =
      filing;
    return {
      caseId,
      scope: filing.scope,
      receiptNumber,
      ...(reportKind === 'APPEAL_REGISTER' && { registerEntry: { received, enteredAt, medium, sourceReceiptNumber } }),
      ...(reportKind === 'INCIDENT' && { incident: { received, incidentTime, reportedTime, facts, evidenceRefs } }),
      caseKind,
      caseRevision,
      caseDigest,
      lifecycle,
      admissibility,
      appealedDecisionId: filing.appealedDecisionId ?? null,
      decisionHeadId: filing.decisionHeadId ?? null,
      decisions,
      referrals,
      closure,
      outstanding,
    };
  }

  preview(actor, policyId, scope) {
    if (!this.db.isTransaction) {
      this.db.exec('BEGIN');
      try {
        const result = this.preview(actor, policyId, scope);
        this.db.exec('COMMIT');
        return result;
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
    const { workspaceId, meetId } = actor;
    const { manifest, policy, deadlinePolicy } = resolveReportPolicy(this.db, workspaceId, meetId, policyId, scope);
    scope ??= policy.scope;
    this.mandate(actor, scope, policy.authorRole ?? roleFor[policy.reportKind], 'GenerateOfficialsReport');
    const cases = [];
    for (const { record } of this.db
      .prepare('SELECT record FROM case_receipts WHERE workspace=? AND meet_id=? ORDER BY case_id')
      .iterate(workspaceId, meetId)) {
      const receipt = JSON.parse(record);
      if (policy.caseKinds.includes(receipt.caseKind) && containsScope(scope, receipt.scope))
        cases.push(this.caseSummary(workspaceId, this.entries.project(workspaceId, receipt), policy.reportKind));
    }
    const cut = validateRecord('OfficialsReportCut', {
      workspaceId,
      scope: Object.fromEntries(Object.entries(scope).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
      recipientPolicyId: policyId,
      ...(policy.authorRole && { authorRole: policy.authorRole }),
      reportKind: policy.reportKind,
      recipient: policy.recipient,
      caseKinds: policy.caseKinds,
      ruleRefs: policy.ruleRefs,
      allowedChannels: policy.allowedChannels,
      deadlinePolicy,
      manifestId: manifest.manifestId,
      manifestRevision: manifest.revision,
      manifestDigest: authorityPayloadDigest(manifest),
      procedureBundleDigest: manifest.procedureBundleDigest,
      cases,
    });
    return { cutDigest: digest(JSON.stringify(cut)), cut };
  }

  generate(actor, { targetId, payload, commandId }) {
    const { reportId, scope, recipientPolicyId, reportKind, cutDigest } = payload;
    const { workspaceId, meetId, principalId, personId, appointmentId, appointmentGeneration } = actor;
    if (targetId !== reportId) throw new ApiError(422, 'REPORT_ID_MISMATCH');
    const ref = resourceRef('jobs', reportId);
    const payloadDigest = authorityPayloadDigest(payload);
    const previous = this.db
      .prepare('SELECT payload_digest FROM officials_reports WHERE workspace=? AND id=?')
      .get(workspaceId, reportId);
    if (previous) {
      this.get(actor, 'jobs', reportId);
      if (previous.payload_digest !== payloadDigest) throw new ApiError(409, 'REPORT_ALREADY_RECORDED');
      return ref;
    }
    const input = this.preview(actor, recipientPolicyId, scope);
    if (input.cut.reportKind !== reportKind) throw new ApiError(409, 'REPORT_POLICY_MISMATCH');
    if (input.cutDigest !== cutDigest) throw new ApiError(409, 'REPORT_CUT_CHANGED');
    const author = {
      principalId,
      personId,
      appointmentId,
      appointmentGeneration,
      role: input.cut.authorRole ?? roleFor[reportKind],
    };
    const artifact = validateRecord('OfficialsReportDocument', {
      reportId,
      author,
      generatedAt: new Date().toISOString(),
      ...input,
    });
    const document = Buffer.from(JSON.stringify(artifact) + '\n');
    requireReportSpace(this.db, document.length);
    const job = validateRecord('JobRecord', {
      jobId: reportId,
      commandId,
      state: 'SUCCEEDED',
      inputDigest: cutDigest,
      bundleDigest: input.cut.procedureBundleDigest,
      resultRef: resourceRef('officials-reports', reportId),
      problem: null,
      attempt: '1',
    });
    this.db
      .prepare('INSERT INTO officials_reports VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        workspaceId,
        meetId,
        reportId,
        principalId,
        personId,
        appointmentId,
        appointmentGeneration,
        payloadDigest,
        digest(document),
        document,
        JSON.stringify(job),
      );
    return ref;
  }

  dispatch(actor, { targetId, commandId, payload }) {
    const { reportId, artifactDigest, recipient, channel, dispatchEvidence, receivedEvidence, dispatchId } = payload;
    if (targetId !== reportId) throw new ApiError(422, 'REPORT_ID_MISMATCH');
    const report = this.get(actor, 'officials-reports', reportId);
    const { cut } = report.artifact;
    this.mandate(actor, cut.scope, report.artifact.author.role, 'RecordReportDispatch');
    if (
      report.artifactDigest !== artifactDigest ||
      recipient !== cut.recipient ||
      !cut.allowedChannels.includes(channel)
    )
      throw new ApiError(409, 'REPORT_DISPATCH_MISMATCH');
    if (
      dispatchId
        ? !receivedEvidence.length || dispatchEvidence.length
        : !dispatchEvidence.length || receivedEvidence.length
    )
      throw new ApiError(422, 'REPORT_DISPATCH_EVIDENCE_REQUIRED');
    if (dispatchId) {
      const sent = this.get(actor, 'report-dispatches', dispatchId);
      if (sent.state !== 'DISPATCHED' || sent.reportId !== reportId || sent.channel !== channel)
        throw new ApiError(409, 'REPORT_DISPATCH_MISMATCH');
    }
    const payloadDigest = authorityPayloadDigest(payload);
    const previous = this.db
      .prepare('SELECT id FROM report_dispatches WHERE workspace=? AND report=? AND payload_digest=?')
      .get(actor.workspaceId, reportId, payloadDigest);
    if (previous) return resourceRef('report-dispatches', previous.id);
    for (const proof of [...dispatchEvidence, ...receivedEvidence])
      this.blobs.content(actor.workspaceId, actor.principalId, proof.digest, cut.scope);
    const record = validateRecord('ReportDispatchRecord', {
      ...payload,
      dispatchId: dispatchId ?? null,
      entryId: commandId,
      state: dispatchId ? 'RECEIPT_RECORDED' : 'DISPATCHED',
      recordedByPersonId: actor.personId,
      appointmentId: actor.appointmentId,
      appointmentGeneration: actor.appointmentGeneration,
      recordedAt: new Date().toISOString(),
    });
    this.db
      .prepare('INSERT INTO report_dispatches VALUES (?,?,?,?,?)')
      .run(actor.workspaceId, commandId, reportId, payloadDigest, JSON.stringify(record));
    return resourceRef('report-dispatches', commandId);
  }

  rows(actor, kind, id, after, limit) {
    if (!this.available) return [];
    const dispatch = kind === 'report-dispatches';
    const from = dispatch
      ? 'report_dispatches d JOIN officials_reports r ON d.workspace=r.workspace AND d.report=r.id'
      : 'officials_reports r';
    const key = dispatch ? 'd.id' : 'r.id';
    const fields = !id
      ? key + ' AS id'
      : dispatch
        ? 'd.record'
        : kind === 'jobs'
          ? 'r.job'
          : 'r.document,r.artifact_digest';
    const where = 'r.workspace=? AND r.meet=? AND r.principal=? AND r.person=? AND r.appointment=? AND r.generation=?';
    return this.db
      .prepare(
        'SELECT ' +
          fields +
          ' FROM ' +
          from +
          ' WHERE ' +
          where +
          ' AND ' +
          key +
          (id ? '=?' : '>? ORDER BY ' + key + ' LIMIT ?'),
      )
      .all(
        actor.workspaceId,
        actor.meetId,
        actor.principalId,
        actor.personId,
        actor.appointmentId,
        actor.appointmentGeneration,
        ...(id ? [id] : [after ?? '', limit]),
      );
  }

  list(actor, kind, after, limit) {
    return this.rows(actor, kind, null, after, limit).map((row) => row.id);
  }

  get(actor, kind, id) {
    const [row] = this.rows(actor, kind, id);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    if (kind === 'jobs') return JSON.parse(row.job);
    if (kind === 'report-dispatches') return JSON.parse(row.record);
    const document = Buffer.from(row.document);
    return kind === 'document' ? document : { artifactDigest: row.artifact_digest, artifact: JSON.parse(document) };
  }
}
