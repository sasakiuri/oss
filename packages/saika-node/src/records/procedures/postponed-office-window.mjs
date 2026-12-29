// SPDX-License-Identifier: Apache-2.0
// @ts-check

import { requireAppointment } from '../../authority-registry.mjs';
import { checkLedgerFile, inspectLedger, openLedgerReader } from '../../ledger/ledger-format.mjs';
import { localLedgerPath } from '../../ledger/ledger-location.mjs';
import { authorityPayloadDigest, utcInstantKey } from '../../procedure-validation.mjs';
import { resolveAdoptedPolicy } from '../../rule-manifest.mjs';
import { ApiError, validateRecord } from '../../wire.mjs';
import { readArchivedIssuedDecision } from '../archive/archive-issued-decision.mjs';
import { isApplied, isServed, isUnstayed } from '../cases/procedure-records.mjs';
import { scheduledChanges } from '../office/schedule-effects.mjs';

/**
 * The effect kind that carries the office changes. Another effect read as one carries none.
 * @typedef {Extract<import('@sasakiuri/saika-protocol/v3').DecisionEffect,
 *   { kind: 'MANUAL_OUTCOME_ONLY' }>} ManualOutcome
 */

export function checkPostponedOfficeWindow(config, grant, selection, window, now) {
  const decisionId = validateRecord('Id', selection.decisionId);
  const suppliedDigest = validateRecord('Digest', selection.timetableDigest);
  const database = localLedgerPath(config.database);
  checkLedgerFile({ ...config, database, mode: 'RECOVERY' });
  const db = openLedgerReader(database);
  try {
    db.exec('BEGIN');
    const identity = inspectLedger(db);
    if (identity.workspaceId !== config.workspaceId || identity.meetId !== config.meetId)
      throw new Error('The selected timetable belongs to another office ledger.');
    const { decision, current, status } = readArchivedIssuedDecision(db, identity, decisionId);
    const { proposal } = decision;
    const paper = proposal.effects.find((e) => e.kind === 'MANUAL_OUTCOME_ONLY' && e.payload.officePostponement);
    const change = /** @type {ManualOutcome} */ (paper)?.payload.officePostponement;
    if (
      !change ||
      (proposal.effects.length !== 1 &&
        !(proposal.effects.length === 2 && scheduledChanges(proposal)?.[0].payload.action === 'POSTPONE'))
    )
      throw new Error('Select an issued records-office postponement.');
    const issues = [...window.issues];
    if (config.mode !== 'ACTIVE') issues.push('OFFICE_READ_ONLY');
    if (!current || !isUnstayed(status) || !isServed(status) || !isApplied(status))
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
    const checkedAt = new Date(now).toISOString();
    const reopening = change.postponedUntil;
    const start = reopening && utcInstantKey(reopening) < utcInstantKey(checkedAt) ? checkedAt : reopening;
    const open = start !== null && utcInstantKey(start) < utcInstantKey(window.plannedEnd);
    if (start === null) issues.push('POSTPONED_INTAKE_TIME_UNKNOWN');
    else if (!open) issues.push('WINDOW_ENDS_BEFORE_POSTPONED_INTAKE');
    if (grant?.permission !== 'schedule-organizer') issues.push('ORGANIZER_GRANT_REQUIRED');
    else if (open) {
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
        appointmentCheckedAt: start,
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
