// SPDX-License-Identifier: MIT
import { DatabaseSync } from 'node:sqlite';

import { readArchivedIssuedDecision } from './archive-issued-decision.mjs';
import { requireAppointment } from './authority-registry.mjs';
import { checkLedgerFile, inspectLedger } from './ledger-format.mjs';
import { localLedgerPath } from './ledger-location.mjs';
import { authorityPayloadDigest } from './procedure-validation.mjs';
import { resolveAdoptedPolicy } from './rule-manifest.mjs';
import { scheduledChanges } from './scheduled-runs.mjs';
import { ApiError, validateRecord } from './wire.mjs';

export function checkPostponedOfficeWindow(config, grant, selection, window, now) {
  const decisionId = validateRecord('Id', selection.decisionId);
  const suppliedDigest = validateRecord('Digest', selection.timetableDigest);
  const database = localLedgerPath(config.database);
  checkLedgerFile({ ...config, database, mode: 'RECOVERY' });
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
    const identity = inspectLedger(db);
    if (identity.workspaceId !== config.workspaceId || identity.meetId !== config.meetId)
      throw new Error('The selected timetable belongs to another office ledger.');
    const { decision, current, status } = readArchivedIssuedDecision(db, identity, decisionId);
    const { proposal } = decision;
    const paper = proposal.effects.find((e) => e.kind === 'MANUAL_OUTCOME_ONLY' && e.payload.officePostponement);
    const change = paper?.payload.officePostponement;
    if (
      !change ||
      (proposal.effects.length !== 1 &&
        !(proposal.effects.length === 2 && scheduledChanges(proposal)?.[0].payload.action === 'POSTPONE'))
    )
      throw new Error('Select an issued records-office postponement.');
    const issues = [...window.issues];
    if (config.mode !== 'ACTIVE') issues.push('OFFICE_READ_ONLY');
    if (
      !current ||
      status.stayedEffectIds.length ||
      status.noticeState !== 'RECIPIENTS_CONFIRMED' ||
      status.effectStatus !== 'APPLIED'
    )
      issues.push('POSTPONEMENT_DECISION_REVIEW_REQUIRED');
    if (change.revisedTimetableDigest !== suppliedDigest) issues.push('POSTPONED_TIMETABLE_DIFFERS');
    let currentManifestDigest = null;
    try {
      const { manifest } = resolveAdoptedPolicy(db, identity.workspaceId, identity.meetId, proposal.procedurePolicyId);
      currentManifestDigest = authorityPayloadDigest(manifest);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409) throw error;
    }
    if (currentManifestDigest !== proposal.ruleManifestDigest) issues.push('POSTPONEMENT_RULE_REVIEW_REQUIRED');
    const start = Math.max(now, Date.parse(change.postponedUntil)),
      end = Date.parse(window.plannedEnd);
    if (end <= start) issues.push('WINDOW_ENDS_BEFORE_POSTPONED_INTAKE');
    if (grant?.permission !== 'schedule-organizer') issues.push('ORGANIZER_GRANT_REQUIRED');
    else if (end > start) {
      try {
        const appointed = requireAppointment(
          db,
          grant,
          proposal.scope,
          'ProposeScheduleChange',
          start,
          'ORGANIZER_MANDATE_REQUIRED',
        );
        if (appointed.role !== 'ORGANIZER') throw new ApiError(403, 'ORGANIZER_MANDATE_REQUIRED');
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 403) throw error;
        issues.push('ORGANIZER_MANDATE_AT_REOPENING');
      }
    }
    return {
      ...window,
      coversWindow: !issues.length,
      issues,
      postponement: {
        decisionId,
        appointmentCheckedAt: new Date(start).toISOString(),
        caseId: proposal.caseId,
        scheduleProposalId: change.scheduleProposalId,
        postponedUntil: change.postponedUntil,
        previousScheduleRevision: change.expectedScheduleRevision,
        revisedScheduleRevision: change.revisedScheduleRevision,
        revisedTimetableDigest: change.revisedTimetableDigest,
        suppliedDigest,
        issuedManifestDigest: proposal.ruleManifestDigest,
        currentManifestDigest,
        ...(grant?.permission === 'schedule-organizer' && {
          appointmentId: grant.appointmentId,
          appointmentGeneration: grant.appointmentGeneration,
        }),
      },
    };
  } finally {
    db.close();
  }
}
