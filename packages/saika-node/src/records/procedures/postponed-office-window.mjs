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
import { allowedTimetableEffects } from '../office/schedule-effects.mjs';

/** @param {import('@sasakiuri/saika-protocol/v3').DecisionProposal} proposal */
function issuedPostponement(proposal) {
  for (const effect of proposal.effects) {
    if (effect.kind !== 'MANUAL_OUTCOME_ONLY' || !effect.payload.officePostponement) continue;
    const change = effect.payload.officePostponement;
    if (allowedTimetableEffects(proposal, change)) return change;
    break;
  }
  throw new Error('Select an issued records-office postponement.');
}

function currentRuleDigest(db, identity, policyId) {
  try {
    const { manifest } = resolveAdoptedPolicy(db, identity.workspaceId, identity.meetId, policyId);
    return authorityPayloadDigest(manifest);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    return null;
  }
}

/** Keep the full precision of a future reopening. The planned end is exclusive. */
function intakeWindow(reopening, plannedEnd, now) {
  const checkedAt = new Date(now).toISOString();
  const start = reopening && utcInstantKey(reopening) < utcInstantKey(checkedAt) ? checkedAt : reopening;
  if (start === null) return { start, issue: 'POSTPONED_INTAKE_TIME_UNKNOWN' };
  const open = utcInstantKey(start) < utcInstantKey(plannedEnd);
  return { start, issue: open ? null : 'WINDOW_ENDS_BEFORE_POSTPONED_INTAKE' };
}

function organizerAtReopening(db, grant, scope, start) {
  try {
    const appointed = requireAppointment(
      db,
      grant,
      scope,
      'ProposeScheduleChange',
      start,
      'ORGANIZER_MANDATE_REQUIRED',
    );
    return appointed.role === 'ORGANIZER';
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 403) throw error;
    return false;
  }
}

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
    const change = issuedPostponement(proposal);
    const issues = [...window.issues];
    if (config.mode !== 'ACTIVE') issues.push('OFFICE_READ_ONLY');
    if (!current || !isUnstayed(status) || !isServed(status) || !isApplied(status))
      issues.push('POSTPONEMENT_DECISION_REVIEW_REQUIRED');
    if (change.revisedTimetableDigest !== suppliedDigest) issues.push('POSTPONED_TIMETABLE_DIFFERS');
    const currentManifestDigest = currentRuleDigest(db, identity, proposal.procedurePolicyId);
    if (currentManifestDigest !== proposal.ruleManifestDigest) issues.push('POSTPONEMENT_RULE_REVIEW_REQUIRED');
    const { start, issue } = intakeWindow(change.postponedUntil, window.plannedEnd, now);
    if (issue) issues.push(issue);
    if (grant?.permission !== 'schedule-organizer') issues.push('ORGANIZER_GRANT_REQUIRED');
    else if (!issue && !organizerAtReopening(db, grant, proposal.scope, start))
      issues.push('ORGANIZER_MANDATE_AT_REOPENING');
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
