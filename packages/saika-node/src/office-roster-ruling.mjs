// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { BlobStore } from './blob-store.mjs';
import { readArchivedIssuedDecision } from './archive-issued-decision.mjs';
import { resolveIssuedProcedure } from './rule-manifest.mjs';
import { containsScope } from './procedure-validation.mjs';
import { utcInstantKey } from './utc-instant.mjs';
import { ApiError, validateRecord } from './wire.mjs';

export function rosterFilingTime(enteredAt, deadline) {
  if (deadline?.trigger !== 'FIXED_TIME' || deadline.boundary === 'OFFICIAL_REVIEW') return 'REVIEW_REQUIRED';
  const when = utcInstantKey(enteredAt),
    cutoff = utcInstantKey(deadline.fixedAt);
  return when < cutoff || (when === cutoff && deadline.boundary === 'INCLUSIVE') ? 'TIMELY' : 'LATE';
}

function sourceMismatch() {
  return new ApiError(409, 'ROSTER_RULING_SOURCE_MISMATCH');
}

function citedAtFreeze(db, workspace, current, proposal, digest) {
  const cited = (refs) => refs.some((r) => r.kind === 'DOCUMENT' && r.digest === digest);
  if (cited(current.evidenceRefs)) return true;
  const cut = db
    .prepare("SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='evidence-cuts' AND id=?")
    .get(workspace, current.caseId, proposal.evidenceCutId);
  if (!cut) return false;
  const frozen = JSON.parse(cut.record);
  if (frozen.cutDigest !== proposal.evidenceCutDigest) return false;
  const submissions = db.prepare(
    "SELECT record_bytes FROM case_entries WHERE workspace=? AND case_id=? AND operation='RecordPartySubmission' AND entry_id IN (SELECT value FROM json_each(?))",
  );
  for (const entry of submissions.iterate(workspace, current.caseId, JSON.stringify(frozen.partySubmissionIds))) {
    const paper = parseWireJson(entry.record_bytes);
    if (paper.submissionKind === 'EVIDENCE' && cited(paper.evidenceRefs)) return true;
  }
  return false;
}

function readRosterDocument(change, content) {
  // Director exports one registration amendment as a local JSON document.
  if (content.size > 256 * 1024) throw new ApiError(409, 'ROSTER_DOCUMENT_REQUIRES_MANUAL_REVIEW');
  let document;
  try {
    document = parseWireJson(Buffer.concat([...content.chunks]));
  } catch {
    throw sourceMismatch();
  }
  const { request, basis } = document?.receipt ?? {};
  if (
    document?.format !== 'saika-team-roster-request' ||
    document.version !== 1 ||
    !request ||
    !basis ||
    request.id !== change.requestId ||
    request.eventId !== change.eventId ||
    basis.eventId !== change.eventId ||
    request.teamId !== change.teamId ||
    basis.teamId !== change.teamId ||
    !Number.isSafeInteger(basis.revision) ||
    String(basis.revision) !== change.baseRevision ||
    !Array.isArray(basis.filed) ||
    !Array.isArray(basis.proposed) ||
    !Array.isArray(basis.resultSources) ||
    createHash('sha256').update(JSON.stringify(basis)).digest('hex') !== request.expectedDigest
  )
    throw sourceMismatch();
  for (const members of [basis.filed, basis.proposed]) {
    if (
      !members.every(
        (m) => m && typeof m.participantId === 'string' && m.participantId.trim() && typeof m.playerName === 'string',
      ) ||
      new Set(members.map((m) => m.participantId)).size !== members.length
    )
      throw sourceMismatch();
  }
  const sourceIds = new Set();
  for (const row of basis.resultSources) {
    if (
      !row ||
      typeof row.participantId !== 'string' ||
      !row.participantId.trim() ||
      typeof row.resultId !== 'string' ||
      !row.resultId.trim() ||
      (row.filedTeamId !== null && typeof row.filedTeamId !== 'string') ||
      sourceIds.has(row.resultId)
    )
      throw sourceMismatch();
    sourceIds.add(row.resultId);
  }
  return basis;
}

function currentRoster(db, workspace, meet, event, team, checkStatus = true) {
  const row = db
    .prepare(
      `SELECT record FROM procedure_records WHERE workspace=? AND kind='office-roster-dispositions'
    AND json_extract(record,'$.meetId')=? AND json_extract(record,'$.eventId')=? AND json_extract(record,'$.teamId')=?
    AND json_extract(record,'$.disposition')='APPROVE_PROSPECTIVE_CHANGE' ORDER BY rowid DESC LIMIT 1`,
    )
    .get(workspace, meet, event, team);
  if (!row) return null;
  const edition = JSON.parse(row.record);
  if (!checkStatus) return edition;
  const { current, status, decisionDigest } = readArchivedIssuedDecision(
    db,
    { workspaceId: workspace, meetId: meet },
    edition.decisionId,
  );
  if (!current || status.effectStatus !== 'APPLIED' || status.stayedEffectIds.length)
    throw new ApiError(409, 'ROSTER_REGISTER_REVIEW_REQUIRED');
  return { ...edition, decisionDigest, workspaceId: workspace };
}

function checkEdition(previous, change, basis) {
  if (!previous) {
    if (!['FIRST_TEAM_RESULT', 'MIGRATED_ROSTER'].includes(basis.source) || basis.approval !== undefined)
      throw new ApiError(409, 'ROSTER_REGISTER_REVISION_CHANGED');
    return;
  }
  if (
    basis.source !== 'APPROVED_ROSTER' ||
    previous.resultingRevision !== change.baseRevision ||
    !isDeepStrictEqual(previous.members, basis.filed) ||
    !isDeepStrictEqual(basis.approval, {
      workspaceId: previous.workspaceId,
      caseId: previous.caseId,
      decisionId: previous.decisionId,
      decisionDigest: previous.decisionDigest,
      requestId: previous.requestId,
    })
  )
    throw new ApiError(409, 'ROSTER_REGISTER_REVISION_CHANGED');
}

export function checkRosterIssue(db, workspace, proposal) {
  const change = proposal.effects[0].payload.officeRosterChange;
  if (change?.disposition !== 'APPROVE_PROSPECTIVE_CHANGE') return;
  const match = db
    .prepare(
      `SELECT d.id FROM procedure_records d WHERE d.workspace=? AND d.kind='decisions'
    AND json_extract(d.record,'$.proposal.scope.meetId')=? AND json_extract(d.record,'$.proposal.effects[0].payload.officeRosterChange.eventId')=?
    AND json_extract(d.record,'$.proposal.effects[0].payload.officeRosterChange.teamId')=?
    AND json_extract(d.record,'$.proposal.effects[0].payload.officeRosterChange.baseRevision')=?
    AND json_extract(d.record,'$.proposal.effects[0].payload.officeRosterChange.disposition')='APPROVE_PROSPECTIVE_CHANGE'
    AND d.id=(SELECT json_extract(record,'$.decisionHeadId') FROM procedure_case_changes c WHERE c.workspace=d.workspace AND c.case_id=d.case_id ORDER BY revision DESC LIMIT 1) LIMIT 1`,
    )
    .get(workspace, proposal.scope.meetId, change.eventId, change.teamId, change.baseRevision);
  if (match) throw new ApiError(409, 'ROSTER_APPROVAL_ALREADY_ISSUED');
}
export function recordRosterDisposition(
  { db, cmd, actor, current, decision, verifyEvidence, save, now },
  applicationReceiptIds,
) {
  const change = decision.proposal.effects[0].payload.officeRosterChange;
  if (!change) return;
  const basis = readRosterDocument(change, verifyEvidence({ kind: 'DOCUMENT', digest: change.documentDigest }));
  const approved = change.disposition === 'APPROVE_PROSPECTIVE_CHANGE';
  const previous = currentRoster(db, cmd.workspaceId, actor.meetId, change.eventId, change.teamId, approved);
  if (approved) checkEdition(previous, change, basis);
  save('office-roster-dispositions', decision.decisionId, 1, {
    ...change,
    meetId: actor.meetId,
    caseId: current.caseId,
    decisionId: decision.decisionId,
    decisionRevision: decision.decisionRevision,
    recordedAt: now,
    applicationReceiptIds,
    originalMembers: basis.filed,
    members: approved ? basis.proposed : basis.filed,
    existingResultCredits: basis.resultSources,
    previousApprovalId: previous?.decisionId ?? null,
  });
}

export function checkOfficeRosterRuling(db, blobs, actor, current, proposal, policy, bundle, external) {
  const [effect] = proposal.effects;
  const rule = policy.officeRosterRule;
  if (!rule && !proposal.effects.some((e) => e.payload.officeRosterChange)) return;
  const change = effect.payload.officeRosterChange;
  if (
    !rule ||
    !change ||
    external ||
    current.caseKind !== 'ELIGIBILITY' ||
    proposal.effects.length !== 1 ||
    effect.kind !== 'MANUAL_OUTCOME_ONLY' ||
    effect.target.targetKind !== 'PROCEDURE' ||
    effect.target.targetId !== current.caseId ||
    effect.payload.officeTimetableReview ||
    effect.payload.officePostponement ||
    effect.payload.officeCopyDelivery ||
    !proposal.ruleRefs.some((ref) => isDeepStrictEqual(ref, rule.ruleRef))
  )
    throw new ApiError(409, 'ROSTER_RULING_SOURCE_REQUIRED');
  const eventScope = {
    meetId: actor.meetId,
    coverage: 'EVENTS',
    eventIds: [change.eventId],
    roundIds: [],
    cellIds: [],
    attemptIds: [],
  };
  if (
    !containsScope(current.scope, eventScope) ||
    current.sourceReceiptNumber !== change.requestId ||
    !citedAtFreeze(db, actor.workspaceId, current, proposal, change.documentDigest)
  )
    throw sourceMismatch();
  const basis = readRosterDocument(
    change,
    blobs.content(actor.workspaceId, actor.principalId, change.documentDigest, current.scope),
  );
  const approved = change.disposition === 'APPROVE_PROSPECTIVE_CHANGE';
  if (BigInt(change.resultingRevision) !== BigInt(change.baseRevision) + (approved ? 1n : 0n)) throw sourceMismatch();
  if (approved)
    checkEdition(currentRoster(db, actor.workspaceId, actor.meetId, change.eventId, change.teamId), change, basis);
  const deadline = bundle.deadlinePolicies.find((p) => p.policyId === rule.deadlinePolicyId);
  if (approved && rosterFilingTime(current.enteredAt, deadline) !== 'TIMELY')
    throw new ApiError(409, 'ROSTER_RULING_DEADLINE_REVIEW_REQUIRED');
}

export function readArchivedRosterRegister(db, identity, { eventId, teamId }) {
  const { workspaceId, meetId } = identity;
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='procedure_records'").get())
    return { eventId, teamId, latestApproval: null, dispositions: [] };
  const rows = db.prepare(`SELECT record FROM procedure_records WHERE workspace=? AND kind='office-roster-dispositions'
    AND json_extract(record,'$.meetId')=? AND json_extract(record,'$.eventId')=? AND json_extract(record,'$.teamId')=? ORDER BY rowid`);
  const dispositions = [];
  let latestApproval = null;
  for (const row of rows.iterate(workspaceId, meetId, eventId, teamId)) {
    const edition = JSON.parse(row.record);
    const { decision, decisionDigest, current, status } = readArchivedIssuedDecision(db, identity, edition.decisionId);
    const change = decision.proposal.effects[0].payload.officeRosterChange;
    if (
      !change ||
      decision.proposal.caseId !== edition.caseId ||
      !Object.entries(change).every(([k, v]) => isDeepStrictEqual(edition[k], v))
    )
      throw sourceMismatch();
    const { policy, bundle } = resolveIssuedProcedure(db, workspaceId, meetId, decision);
    const deadline = bundle.deadlinePolicies.find((p) => p.policyId === policy.officeRosterRule?.deadlinePolicyId);
    const receipt = db
      .prepare('SELECT owner,record FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id=?')
      .get(workspaceId, meetId, edition.caseId);
    if (!receipt || !deadline || !policy.officeRosterRule) throw sourceMismatch();
    const original = JSON.parse(receipt.record);
    const { enteredAt, receiptNumber } = original;
    const archiveBlobs = new BlobStore(db, { readOnly: true });
    const basis = readRosterDocument(
      change,
      archiveBlobs.content(workspaceId, receipt.owner, change.documentDigest, original.scope),
    );
    if (
      !isDeepStrictEqual(edition.originalMembers, basis.filed) ||
      !isDeepStrictEqual(
        edition.members,
        change.disposition === 'APPROVE_PROSPECTIVE_CHANGE' ? basis.proposed : basis.filed,
      ) ||
      !isDeepStrictEqual(edition.existingResultCredits, basis.resultSources)
    )
      throw sourceMismatch();
    const reviewRequired = !current || status.stayedEffectIds.length > 0 || status.effectStatus !== 'APPLIED';
    const disposition = {
      ...edition,
      decisionDigest,
      receiptNumber,
      enteredAt,
      filingTime: rosterFilingTime(enteredAt, deadline),
      deadline,
      ruleRef: policy.officeRosterRule.ruleRef,
      authority: decision.authority,
      reviewRequired,
    };
    if (change.disposition === 'APPROVE_PROSPECTIVE_CHANGE')
      latestApproval = { decisionId: decision.decisionId, revision: edition.resultingRevision, reviewRequired };
    dispositions.push(disposition);
  }
  return { eventId, teamId, latestApproval, dispositions };
}

export function servedRosterRuling(db, actor, receipt) {
  const { workspaceId, meetId } = actor;
  if (
    receipt.caseKind !== 'ELIGIBILITY' ||
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='procedure_records'").get()
  )
    return null;
  const row = db
    .prepare(
      "SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='office-roster-dispositions' ORDER BY rowid DESC LIMIT 1",
    )
    .get(workspaceId, receipt.caseId);
  if (!row) return null;
  const filed = JSON.parse(row.record);
  const { decision, decisionDigest, current, status } = readArchivedIssuedDecision(
    db,
    { workspaceId, meetId },
    filed.decisionId,
  );
  const change = decision.proposal.effects[0].payload.officeRosterChange;
  if (
    !change ||
    change.requestId !== receipt.sourceReceiptNumber ||
    change.documentDigest !== filed.documentDigest ||
    filed.meetId !== meetId ||
    decision.proposal.caseId !== receipt.caseId
  )
    throw sourceMismatch();
  const latest = currentRoster(db, workspaceId, meetId, change.eventId, change.teamId, false);
  let state = 'CURRENT';
  if (
    !current ||
    status.stayedEffectIds.length ||
    status.effectStatus !== 'APPLIED' ||
    status.noticeState !== 'RECIPIENTS_CONFIRMED'
  )
    state = 'REVIEW_REQUIRED';
  else if (change.disposition === 'APPROVE_PROSPECTIVE_CHANGE' && latest?.decisionId !== decision.decisionId)
    state = 'SUPERSEDED';
  return validateRecord('FiledRosterRulingReceipt', {
    ...change,
    workspaceId,
    meetId,
    caseId: receipt.caseId,
    decisionId: decision.decisionId,
    decisionDigest,
    decisionRevision: decision.decisionRevision,
    recordedAt: filed.recordedAt,
    state,
  });
}
