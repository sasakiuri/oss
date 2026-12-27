// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { requireAppointment } from '../../authority-registry.mjs';
import { hasTable, readSnapshot, writeTransaction } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest as digest, containsScope } from '../../procedure-validation.mjs';
import { requireValue, resourceRef, validateRecord } from '../../wire.mjs';

import { bindAttemptTimetables } from './venue-attempt-timetable.mjs';
import { requireVenueLineage } from './venue-result-lineage.mjs';
import { readVenueResultRegisters } from './venue-result-registers.mjs';
import { readVenueResultSheets } from './venue-result-sheets.mjs';

/**
 * @typedef {import('@sasakiuri/saika-protocol/v3').VenueSubmissionRecord} Edition
 * @typedef {ReturnType<typeof readVenueResultSheets>['entries']} Entries
 * @typedef {import('./venue-result-sheets.mjs').Submission['actor'] &
 *   Pick<Edition, 'scopeDigest' | 'appointmentId' | 'appointmentGeneration' | 'resultOwner'> &
 *   {permission: 'venue-result-submitter', personId: string}} Submitter
 */

/** @typedef {import('@sasakiuri/saika-protocol/v3').VenueResultPage['rows'][number]} VenueRow */
const pageSize = 32;

/**
 * @param {import('./venue-result-registers.mjs').RegisteredVenue} venue
 * @param {ReturnType<VenueResults['currentHead']>} head
 * @param {string | null} entryId
 * @param {{version: string, reported: string} | undefined} item
 * @returns {VenueRow}
 */
function venueRow(venue, head, entryId, item) {
  const { record, current, ruleStatus } = head;
  /** @type {VenueRow['state']} */
  let state;
  if (!record) state = 'AWAITING_SUBMISSION';
  else if (!current) state = 'REGISTER_CHANGED';
  else if (!entryId) state = 'NO_ENTRIES_EXPECTED';
  else state = item ? 'RECEIVED' : 'MISSING_ENTRY';
  return {
    venueId: venue.venueId,
    sourceEpoch: venue.sourceEpoch,
    headSourceEpoch: record?.sourceEpoch ?? null,
    entryId,
    submissionId: record?.submissionId ?? null,
    sourceRevision: record?.sourceRevision ?? null,
    resultRevisionId: item?.version ?? null,
    reportedResult: item?.reported ?? null,
    state,
    ruleStatus,
    unresolvedCaseCount: current ? record.unresolvedCaseCount : null,
  };
}

export class VenueResults {
  /**
   * Runs in the filing transaction after a venue submission is recorded, with the edition, its entries and the
   * actor. The composition connects the stores that follow venue results.
   * @type {((edition: Edition, entries: Entries, actor: Submitter) => void) | undefined}
   */
  onSubmission;

  constructor(db, { blobs, config }) {
    this.db = db;
    this.blobs = blobs;
    this.config = config;
    this.plans = readVenueResultRegisters(db, blobs, config);
    this.hasAttempts = hasTable(db, 'venue_result_attempts');
    if (this.hasAttempts) bindAttemptTimetables(db, config, this.plans.values());
    if (config.mode === 'ACTIVE' && config.venueRecordKeys)
      writeTransaction(this.db, () => config.venueRecordKeys.bind(db));
    this.available = hasTable(db, 'venue_result_submissions');
    if (this.available) {
      const previousScope = db.prepare(
        "SELECT 1 FROM venue_result_submissions WHERE workspace=? AND scope=? AND json_extract(record,'$.scopeDigest')<>? LIMIT 1",
      );
      for (const plan of this.plans.values())
        requireValue(!previousScope.get(config.workspaceId, plan.scopeId, plan.scopeDigest), 'RESULT_SCOPE_ID_REBOUND');
    }
  }
  assigned(actor, scopeId) {
    const plan = this.plans.get(scopeId);
    return (
      !!plan &&
      actor.workspaceId === this.config.workspaceId &&
      actor.meetId === this.config.meetId &&
      actor.scopeId === scopeId &&
      actor.scopeDigest === plan.scopeDigest &&
      (['candidate-preparer', 'result-reviewer', 'result-publisher'].includes(actor.permission) ||
        (actor.permission === 'venue-result-submitter' &&
          !!actor.sourceEpoch &&
          isDeepStrictEqual(plan.byVenue.get(actor.venueId)?.resultOwner, actor.resultOwner) &&
          plan.byVenue.get(actor.venueId)?.sourceEpoch === actor.sourceEpoch))
    );
  }
  hasOnlyRegisteredProtests(workspace, record, pendingProtests) {
    const row = this.db
      .prepare('SELECT source_command FROM venue_result_submissions WHERE workspace=? AND id=?')
      .get(workspace, record.submissionId);
    const { manifest } = /** @type {import('@sasakiuri/saika-protocol/v3').SubmitVenueResultCommand} */ (
      parseWireJson(row.source_command)
    ).payload;
    return (
      digest(manifest) === record.manifestDigest && manifest.unresolvedCaseIds.every((id) => pendingProtests.has(id))
    );
  }
  revision() {
    return this.db.prepare('SELECT CAST(COALESCE(MAX(seq),0) AS TEXT) AS revision FROM venue_result_submissions').get()
      .revision;
  }
  head(actor, scopeId, venueId) {
    return this.db
      .prepare(
        'SELECT record,entry_digest FROM venue_result_submissions WHERE workspace=? AND meet=? AND scope=? AND venue=? ORDER BY seq DESC LIMIT 1',
      )
      .get(actor.workspaceId, actor.meetId, scopeId, venueId);
  }
  currentHead(actor, plan, venue) {
    const head = this.head(actor, plan.scopeId, venue.venueId);
    const record = head && JSON.parse(head.record);
    const current =
      !!record &&
      record.sourceEpoch === venue.sourceEpoch &&
      isDeepStrictEqual(record.resultOwner, venue.resultOwner) &&
      record.scopeDigest === plan.scopeDigest &&
      head.entry_digest === venue.entryDigest;
    /** @type {VenueRow['ruleStatus']} */
    const ruleStatus = !current
      ? 'UNRECEIVED'
      : digest(record.ruleDependencies) === digest(plan.basis)
        ? 'MATCHED'
        : 'REVIEW_REQUIRED';
    return { record, current, ruleStatus };
  }
  entryVersion(workspace, submissionId, entryId) {
    return this.db
      .prepare('SELECT version FROM venue_result_members WHERE workspace=? AND submission=? AND entry=?')
      .get(workspace, submissionId, entryId)?.version;
  }
  // Resolve the cut on the authenticated venue edition, including the owner registered when it was filed.
  decisionInputs(proposal) {
    const { workspaceId } = this.config,
      inputs = [];
    if (!this.available || proposal.effects.length !== proposal.affectedTargets.length) return null;
    for (const effect of proposal.effects) {
      const { target, payload } = effect;
      if (
        effect.kind !== 'SET_ENTRY_STATUS' ||
        target.targetKind !== 'ENTRY' ||
        payload.entryId !== target.targetId ||
        !['DNS', 'DNF', 'DSQ'].includes(payload.status)
      )
        return null;
      let input;
      for (const plan of this.plans.values()) {
        if (
          !containsScope(proposal.scope, plan.scope) ||
          !plan.basis.some((dep) => dep.kind === 'RULE' && dep.digest === proposal.ruleManifestDigest)
        )
          continue;
        for (const venue of plan.byVenue.values()) {
          if (
            !venue.entries.has(target.targetId) ||
            venue.resultOwner?.nodeId !== target.ownerNodeId ||
            venue.resultOwner.epoch !== target.ownerEpoch
          )
            continue;
          if (input) return null;
          const { current, record, ruleStatus } = this.currentHead(this.config, plan, venue);
          if (!current || ruleStatus !== 'MATCHED' || record.sourceRevision !== target.expectedRevision) return null;
          const version = this.entryVersion(workspaceId, record.submissionId, target.targetId);
          input = {
            effectId: effect.effectId,
            entryId: target.targetId,
            scopeId: plan.scopeId,
            venueId: venue.venueId,
            sourceEpoch: venue.sourceEpoch,
            resultOwner: venue.resultOwner,
            submissionId: record.submissionId,
            resultRevisionId: version ?? null,
            ruleManifestDigest: proposal.ruleManifestDigest,
          };
        }
      }
      if (!input) return null;
      inputs.push(input);
    }
    return inputs;
  }
  heldEntryThrough(input, previousId) {
    if (!previousId) return false;
    const w = this.config.workspaceId;
    // A missing entry, reassignment or intervening correction breaks the frozen input even if the old version later returns.
    const result = this.db
      .prepare(
        `SELECT COUNT(*) AS n,
      COUNT(*) FILTER (WHERE s.epoch!=? OR json_extract(s.record,'$.resultOwner.nodeId') IS NOT ? OR
        json_extract(s.record,'$.resultOwner.epoch') IS NOT ? OR m.version IS NOT ?) AS changed
      FROM venue_result_submissions s LEFT JOIN venue_result_members m ON m.workspace=s.workspace AND m.submission=s.id AND m.entry=?
      WHERE s.workspace=? AND s.scope=? AND s.venue=? AND s.seq BETWEEN
      (SELECT seq FROM venue_result_submissions WHERE workspace=? AND id=?) AND
      (SELECT seq FROM venue_result_submissions WHERE workspace=? AND id=?)`,
      )
      .get(
        input.sourceEpoch,
        input.resultOwner.nodeId,
        input.resultOwner.epoch,
        input.resultRevisionId,
        input.entryId,
        w,
        input.scopeId,
        input.venueId,
        w,
        input.submissionId,
        w,
        previousId,
      );
    return result.n > 0 && result.changed === 0;
  }
  matchesEntry(input, version, sinceSubmission) {
    const plan = this.plans.get(input.scopeId),
      venue = plan?.byVenue.get(input.venueId);
    if (
      !venue ||
      venue.sourceEpoch !== input.sourceEpoch ||
      !isDeepStrictEqual(venue.resultOwner, input.resultOwner) ||
      !venue.entries.has(input.entryId)
    )
      return false;
    const { record, current, ruleStatus } = this.currentHead(this.config, plan, venue);
    return (
      current &&
      ruleStatus === 'MATCHED' &&
      record.ruleDependencies.some((dep) => dep.kind === 'RULE' && dep.digest === input.ruleManifestDigest) &&
      (sinceSubmission
        ? this.heldEntryThrough(
            { ...input, submissionId: sinceSubmission, resultRevisionId: version },
            record.submissionId,
          )
        : this.entryVersion(this.config.workspaceId, record.submissionId, input.entryId) === version)
    );
  }
  applicationsCurrent(outbox) {
    return (
      !outbox?.entryInputs ||
      outbox.entryInputs.every((input) => {
        const applied = outbox.entryReceipts?.[input.effectId];
        return (
          applied?.status === 'APPLIED' && this.matchesEntry(input, applied.resultRevisionId, applied.submissionId)
        );
      })
    );
  }

  record(actor, cmd, raw) {
    return writeTransaction(this.db, () => this.#record(actor, cmd, raw));
  }

  #record(actor, cmd, raw) {
    const { submissionId, expectedMeetRevision, manifest } = cmd.payload;
    const { workspaceId, meetId, scopeId, sourceEpoch, venueId } = actor;
    requireValue(
      this.config.mode === 'ACTIVE' &&
        actor.permission === 'venue-result-submitter' &&
        this.assigned(actor, scopeId) &&
        manifest.venueId === venueId &&
        manifest.meetId === meetId,
      'VENUE_ASSIGNMENT_REQUIRED',
      403,
    );
    requireValue(cmd.targetId === submissionId, 'SUBMISSION_ID_MISMATCH', 422);
    const plan = this.plans.get(scopeId),
      venue = plan.byVenue.get(venueId);
    const now = Date.now();
    requireAppointment(this.db, actor, plan.scope, 'SubmitVenueResult', now, 'VENUE_RESULT_MANDATE_REQUIRED');
    const manifestDigest = digest(manifest),
      ref = resourceRef('venue-submissions', submissionId);
    const keys = this.config.venueRecordKeys;
    const proof = cmd.payload.ownerAttestation;
    const remoteOwner = keys?.requiresOwner(venue.resultOwner);
    requireValue(!proof || remoteOwner, 'UNREGISTERED_VENUE_ATTESTATION');
    const prior = this.db
      .prepare('SELECT record FROM venue_result_submissions WHERE workspace=? AND id=?')
      .get(workspaceId, submissionId);
    if (prior) {
      const stored = this.get(actor, submissionId);
      if (remoteOwner) {
        keys.verifyEdition(proof, stored);
        requireValue(isDeepStrictEqual(proof, stored.ownerAttestation), 'VENUE_OWNER_ATTESTATION_MISMATCH');
      }
      requireValue(stored.manifestDigest === manifestDigest, 'SUBMISSION_ID_CONFLICT');
      return ref;
    }
    requireValue(expectedMeetRevision === this.revision(), 'MEET_REVISION_CHANGED');
    const { basis, origin, entries, externalResult } = readVenueResultSheets(this.blobs, {
      actor,
      plan,
      venue,
      submissionId,
      manifest,
    });
    const headRow = this.head(actor, scopeId, venueId);
    const head = headRow && JSON.parse(headRow.record);
    requireVenueLineage(head, origin, externalResult, {
      canAttest: () => remoteOwner || keys?.isLocal(venue.resultOwner),
      epochRecorded: () =>
        !!this.db
          .prepare(
            'SELECT 1 FROM venue_result_submissions WHERE workspace=? AND meet=? AND scope=? AND venue=? AND epoch=?',
          )
          .get(workspaceId, meetId, scopeId, venueId, sourceEpoch),
    });
    const meetRevision = (BigInt(expectedMeetRevision) + 1n).toString();
    /** @type {Edition} */
    const record = validateRecord('VenueSubmissionRecord', {
      ...origin,
      ...(venue.resultOwner && { resultOwner: venue.resultOwner }),
      scopeDigest: plan.scopeDigest,
      meetRevision,
      manifestDigest,
      ruleDependencies: basis,
      unresolvedCaseCount: String(manifest.unresolvedCaseIds.length),
      artifactRefs: manifest.artifactRefs,
      ...(externalResult && { externalResult }),
      confirmedByPersonId: actor.personId,
      appointmentId: actor.appointmentId,
      appointmentGeneration: actor.appointmentGeneration,
      receivedAt: new Date(now).toISOString(),
    });
    if (remoteOwner) {
      keys.verifyEdition(proof, record);
      record.ownerAttestation = proof;
    } else if (keys?.isLocal(venue.resultOwner)) record.ownerAttestation = keys.attest(record);
    this.#insertSubmission(record, venue.entryDigest, raw);
    this.#fileEntries(record, plan, entries);
    this.onSubmission?.(record, entries, actor);
    return ref;
  }

  /**
   * @param {Edition} record
   * @param {string} entryDigest
   * @param {Uint8Array} raw
   */
  #insertSubmission(record, entryDigest, raw) {
    const { workspaceId, meetId, submissionId, scopeId, venueId, sourceEpoch, meetRevision } = record;
    this.db
      .prepare('INSERT INTO venue_result_submissions VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(
        BigInt(meetRevision),
        workspaceId,
        meetId,
        submissionId,
        scopeId,
        venueId,
        sourceEpoch,
        entryDigest,
        JSON.stringify(record),
        raw,
      );
  }

  /**
   * A repeated version must still describe the same result and scheduled attempt.
   * Each edition records its membership even when it reuses all of its versions.
   * @param {Edition} record
   * @param {import('./venue-result-registers.mjs').VenueResultPlan} plan
   * @param {Entries} entries
   */
  #fileEntries(record, plan, entries) {
    const { workspaceId, submissionId, venueId } = record;
    const insert = this.db.prepare(
      'INSERT INTO venue_result_versions VALUES(?,?,?,?,?) ON CONFLICT(workspace,version) DO NOTHING',
    );
    const find = this.db.prepare(
      'SELECT entry,venue,reported FROM venue_result_versions WHERE workspace=? AND version=?',
    );
    const member = this.db.prepare('INSERT INTO venue_result_members VALUES(?,?,?,?)');
    const qualification = this.db.prepare(
      'SELECT record FROM venue_qualification_results WHERE workspace=? AND version=?',
    );
    const addQualification = this.db.prepare('INSERT INTO venue_qualification_results VALUES(?,?,?)');
    for (const { entryId, attemptId, resultRevisionId, reportedResult, qualification: result } of entries.values()) {
      const attempt = plan.timetable?.attempts.get(attemptId);
      if (!insert.run(workspaceId, resultRevisionId, venueId, entryId, reportedResult).changes) {
        const old = find.get(workspaceId, resultRevisionId);
        const saved = qualification.get(workspaceId, resultRevisionId);
        requireValue(
          old.venue === venueId &&
            old.entry === entryId &&
            old.reported === reportedResult &&
            isDeepStrictEqual(result, saved ? JSON.parse(saved.record) : undefined) &&
            attempt?.slot.attemptId === this.filedAttempt(workspaceId, resultRevisionId)?.slot.attemptId,
          'RESULT_VERSION_CONFLICT',
        );
      } else {
        if (result) addQualification.run(workspaceId, resultRevisionId, JSON.stringify(result));
        if (attempt)
          this.db
            .prepare('INSERT INTO venue_result_attempts VALUES(?,?,?)')
            .run(workspaceId, resultRevisionId, JSON.stringify(attempt));
      }
      member.run(workspaceId, submissionId, entryId, resultRevisionId);
    }
  }

  get(actor, id) {
    const row =
      this.available &&
      this.db
        .prepare('SELECT record FROM venue_result_submissions WHERE workspace=? AND meet=? AND id=?')
        .get(actor.workspaceId, actor.meetId, id);
    const record = row && JSON.parse(row.record);
    requireValue(
      record &&
        this.assigned(actor, record.scopeId) &&
        actor.scopeDigest === record.scopeDigest &&
        (actor.permission === 'candidate-preparer' ||
          (record.venueId === actor.venueId && record.sourceEpoch === actor.sourceEpoch)),
      'NOT_FOUND',
      404,
    );
    return record;
  }
  filedAttempt(workspace, version) {
    if (!this.hasAttempts) return undefined;
    const row = this.db
      .prepare('SELECT record FROM venue_result_attempts WHERE workspace=? AND version=?')
      .get(workspace, version);
    return row && JSON.parse(row.record);
  }
  entry(actor, submissionId, entryId) {
    requireValue(['venue-result-submitter', 'candidate-preparer'].includes(actor.permission), 'NOT_FOUND', 404);
    const receipt = this.get(actor, submissionId);
    const result = this.db
      .prepare(
        `SELECT v.version AS resultRevisionId, v.reported AS reportedResult
      FROM venue_result_members m JOIN venue_result_versions v ON v.workspace=m.workspace AND v.version=m.version
      WHERE m.workspace=? AND m.submission=? AND m.entry=? AND v.entry=m.entry AND v.venue=?`,
      )
      .get(actor.workspaceId, submissionId, entryId, receipt.venueId);
    // Earlier archives can contain filed text before structured qualification results were introduced.
    if (result && hasTable(this.db, 'venue_qualification_results')) {
      const qualified = this.db
        .prepare('SELECT record FROM venue_qualification_results WHERE workspace=? AND version=?')
        .get(actor.workspaceId, result.resultRevisionId);
      if (qualified) result.qualification = JSON.parse(qualified.record);
    }
    const attempt = result && this.filedAttempt(actor.workspaceId, result.resultRevisionId);
    if (attempt) result.attempt = attempt;
    return validateRecord('VenueEntryFiling', { receipt, entryId, result: result ? { ...result } : null });
  }

  list(actor, after, limit) {
    if (!this.available || !this.assigned(actor, actor.scopeId)) return [];
    const submitter = actor.permission === 'venue-result-submitter';
    return this.db
      .prepare(
        `SELECT id FROM venue_result_submissions WHERE workspace=? AND meet=? AND scope=?
      AND json_extract(record,'$.scopeDigest')=? AND id>? ${submitter ? 'AND venue=? AND epoch=?' : ''} ORDER BY id LIMIT ?`,
      )
      .all(
        actor.workspaceId,
        actor.meetId,
        actor.scopeId,
        actor.scopeDigest,
        after ?? '',
        ...(submitter ? [actor.venueId, actor.sourceEpoch] : []),
        limit,
      )
      .map((r) => r.id);
  }
  page(actor, scopeId, params) {
    requireValue(
      ['candidate-preparer', 'venue-result-submitter'].includes(actor.permission) && this.assigned(actor, scopeId),
      'NOT_FOUND',
      404,
    );
    requireValue(this.config.mode === 'ACTIVE', 'VENUE_RESULTS_UNAVAILABLE', 503);
    for (const key of params.keys()) {
      requireValue(['from', 'snapshot'].includes(key) && params.getAll(key).length === 1, 'INVALID_VENUE_PAGE', 400);
    }
    return readSnapshot(this.db, () => this.#page(actor, scopeId, params));
  }

  #page(actor, scopeId, params) {
    const plan = this.plans.get(scopeId),
      meetRevision = this.revision();
    const ids = actor.permission === 'candidate-preparer' ? plan.orderedVenues : [actor.venueId];
    const snapshot = digest({ meetRevision, registerDigest: plan.registerDigest, venues: ids });
    const from = params.get('from') ?? '0';
    requireValue(/^(0|[1-9][0-9]{0,7})$/.test(from), 'INVALID_VENUE_PAGE', 400);
    if (from !== '0' || params.has('snapshot'))
      requireValue(params.get('snapshot') === snapshot, 'VENUE_RESULTS_CHANGED');
    const start = Number(from),
      rows = [];
    let skip = start;
    let next = null;
    const find = this.db.prepare(`SELECT v.version,v.reported FROM venue_result_members m JOIN venue_result_versions v
      ON v.workspace=m.workspace AND v.version=m.version WHERE m.workspace=? AND m.submission=? AND m.entry=?`);
    for (const [venueIndex, venueId] of ids.entries()) {
      const venue = plan.byVenue.get(venueId);
      // Even an empty venue contributes one status row.
      const count = Math.max(1, venue.entries.size);
      if (skip >= count) {
        skip -= count;
        continue;
      }
      const head = this.currentHead(actor, plan, venue);
      const end = Math.min(count, skip + pageSize - rows.length);
      for (let index = skip; index < end; index++) {
        const entryId = venue.ordered[index] ?? null;
        const item =
          entryId && head.current ? find.get(actor.workspaceId, head.record.submissionId, entryId) : undefined;
        rows.push(venueRow(venue, head, entryId, item));
      }
      if (rows.length === pageSize) {
        if (end < count || venueIndex + 1 < ids.length) next = String(start + rows.length);
        break;
      }
      skip = 0;
    }
    requireValue(rows.length > 0, 'INVALID_VENUE_PAGE', 400);
    return {
      scopeId,
      registerDigest: plan.registerDigest,
      meetRevision,
      snapshot,
      next,
      rows,
    };
  }
}
