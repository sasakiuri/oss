// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { requireAppointment } from './authority-registry.mjs';
import { verifyEntryReport } from './entry-decision-application.mjs';
import { maxOfficialResultBytes, readOfficialResult, registeredExport } from './official-result-export.mjs';
import { authorityPayloadDigest as digest, containsScope, receiptScopeKey } from './procedure-validation.mjs';
import { readAttemptTimetable } from './venue-attempt-timetable.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

const sheetType = 'application/vnd.saika.venue-results+json';
function requireValue(valid, code, status = 409) {
  if (!valid) throw new ApiError(status, code);
}
function sameIds(actual, expected) {
  return (
    actual.length === expected.size && new Set(actual).size === actual.length && actual.every((id) => expected.has(id))
  );
}

function ruleBasis(dependencies) {
  const basis = dependencies.filter((dep) => dep.kind === 'RULE' || dep.kind === 'ENGINE');
  requireValue(
    basis.some((dep) => dep.kind === 'RULE'),
    'VENUE_RULE_MANIFEST_REQUIRED',
  );
  const byKey = new Map(basis.map((dep) => [JSON.stringify([dep.kind, dep.id]), dep]));
  requireValue(byKey.size === basis.length, 'DUPLICATE_RULE_BASIS');
  return [...byKey.keys()].sort().map((key) => byKey.get(key));
}

function registers(db, blobs, config) {
  const plans = new Map();
  for (const value of config.venueResultRegisters ?? []) {
    const { scopeId, scope, ruleDependencies, venues } = validateRecord('VenueResultRegister', value);
    requireValue(scope.meetId === config.meetId && !plans.has(scopeId), 'INVALID_VENUE_RESULT_REGISTER');
    const timetable = value.attemptTimetable && readAttemptTimetable(db, blobs, config, value);
    const basis = ruleBasis(ruleDependencies);
    requireValue(basis.length === ruleDependencies.length, 'INVALID_RULE_BASIS');
    const byVenue = new Map(),
      assigned = new Set();
    const scopeDigest = receiptScopeKey(scope);
    for (const { venueId, sourceEpoch, resultOwner, entryIds, externalResultSource } of venues) {
      requireValue(!byVenue.has(venueId), 'DUPLICATE_RESULT_VENUE');
      for (const entryId of entryIds) {
        requireValue(!assigned.has(entryId), 'CONFLICTING_VENUE_ENTRY_ASSIGNMENT');
        assigned.add(entryId);
      }
      const ordered = [...entryIds].sort();
      const entries = new Set(ordered);
      const external = externalResultSource && registeredExport(externalResultSource, entries);
      const rosterDigest = external
        ? digest([ordered, external])
        : 'sha256:' + createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
      const entryDigest = timetable ? digest([rosterDigest, value.attemptTimetable]) : rosterDigest;
      byVenue.set(venueId, { venueId, sourceEpoch, resultOwner, entryDigest, ordered, entries, external });
    }
    const orderedVenues = [...byVenue.keys()].sort();
    const registerDigest = digest({
      scopeId,
      scopeDigest,
      basis,
      venues: orderedVenues.map((id) => {
        const { venueId, sourceEpoch, resultOwner, entryDigest } = byVenue.get(id);
        return { venueId, sourceEpoch, entryDigest, ...(resultOwner && { resultOwner }) };
      }),
    });
    plans.set(scopeId, {
      scopeId,
      scope,
      scopeDigest,
      basis,
      byVenue,
      orderedVenues,
      registerDigest,
      timetable,
      filing: value.attemptTimetable,
    });
  }
  return plans;
}

export class VenueResults {
  constructor(db, blobs, config, onSubmission) {
    this.onSubmission = onSubmission;
    this.db = db;
    this.blobs = blobs;
    this.config = config;
    this.plans = registers(db, blobs, config);
    if (config.mode === 'ACTIVE')
      db.exec(`
      CREATE TABLE IF NOT EXISTS venue_result_submissions(
        seq INTEGER PRIMARY KEY, workspace TEXT NOT NULL, meet TEXT NOT NULL, id TEXT NOT NULL, scope TEXT NOT NULL,
        venue TEXT NOT NULL, epoch TEXT NOT NULL, entry_digest TEXT NOT NULL, record TEXT NOT NULL,
        source_command BLOB NOT NULL, UNIQUE(workspace,id)) STRICT;
      CREATE INDEX IF NOT EXISTS venue_result_heads ON venue_result_submissions(workspace,meet,scope,venue,seq);
      CREATE INDEX IF NOT EXISTS venue_result_epochs ON venue_result_submissions(workspace,meet,scope,venue,epoch);
      CREATE TABLE IF NOT EXISTS venue_record_keys(node TEXT NOT NULL, epoch TEXT NOT NULL, spki TEXT NOT NULL,
        PRIMARY KEY(node,epoch)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_entry_applications(
        workspace TEXT NOT NULL, decision TEXT NOT NULL, effect TEXT NOT NULL, revision INTEGER NOT NULL,
        submission TEXT NOT NULL, version TEXT NOT NULL, receipt TEXT NOT NULL, instruction TEXT NOT NULL,
        PRIMARY KEY(workspace,decision,effect,revision),
        FOREIGN KEY(workspace,submission) REFERENCES venue_result_submissions(workspace,id)) STRICT;
      CREATE INDEX IF NOT EXISTS venue_entry_order_history ON venue_entry_applications(
        workspace, json_extract(instruction,'$.input.entryId'),
        coalesce(json_extract(instruction,'$.priorDecisions[0].decisionId'),decision),
        coalesce(json_array_length(instruction,'$.priorDecisions'),0) DESC);
      CREATE TABLE IF NOT EXISTS venue_result_versions(workspace TEXT NOT NULL, version TEXT NOT NULL, venue TEXT NOT NULL,
        entry TEXT NOT NULL, reported TEXT NOT NULL, PRIMARY KEY(workspace,version)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_qualification_results(workspace TEXT NOT NULL, version TEXT NOT NULL,
        record TEXT NOT NULL, PRIMARY KEY(workspace,version),
        FOREIGN KEY(workspace,version) REFERENCES venue_result_versions(workspace,version)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_attempt_timetables(
        seq INTEGER PRIMARY KEY, workspace TEXT NOT NULL, scope TEXT NOT NULL, revision TEXT NOT NULL, digest TEXT NOT NULL,
        UNIQUE(workspace,scope,revision)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_attempt_identities(
        workspace TEXT NOT NULL, attempt TEXT NOT NULL, entry TEXT NOT NULL, person TEXT NOT NULL, event TEXT NOT NULL,
        PRIMARY KEY(workspace,attempt)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_result_attempts(
        workspace TEXT NOT NULL, version TEXT NOT NULL, record TEXT NOT NULL CHECK(json_valid(record)),
        PRIMARY KEY(workspace,version), FOREIGN KEY(workspace,version) REFERENCES venue_result_versions(workspace,version)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_result_members(workspace TEXT NOT NULL, submission TEXT NOT NULL,
        entry TEXT NOT NULL, version TEXT NOT NULL, PRIMARY KEY(workspace,submission,entry),
        FOREIGN KEY(workspace,submission) REFERENCES venue_result_submissions(workspace,id),
        FOREIGN KEY(workspace,version) REFERENCES venue_result_versions(workspace,version)) STRICT;
    `);
    if (config.mode === 'ACTIVE')
      for (const table of [
        'venue_attempt_timetables',
        'venue_attempt_identities',
        'venue_result_attempts',
        'venue_result_submissions',
        'venue_entry_applications',
        'venue_record_keys',
        'venue_result_versions',
        'venue_result_members',
        'venue_qualification_results',
      ])
        for (const mutation of ['UPDATE', 'DELETE'])
          db.exec(`CREATE TRIGGER IF NOT EXISTS preserve_${table}_${mutation} BEFORE ${mutation} ON ${table}
        BEGIN SELECT RAISE(ABORT,'Immutable venue result'); END;`);
    this.hasAttempts = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='venue_result_attempts'").get();
    if (this.hasAttempts) {
      const latest = db.prepare(
        'SELECT revision,digest FROM venue_attempt_timetables WHERE workspace=? AND scope=? ORDER BY seq DESC LIMIT 1',
      );
      for (const plan of this.plans.values()) {
        const previous = latest.get(config.workspaceId, plan.scopeId);
        if (
          previous &&
          (!plan.timetable ||
            BigInt(plan.timetable.revision) < BigInt(previous.revision) ||
            (plan.timetable.revision === previous.revision && plan.filing.documentDigest !== previous.digest))
        )
          throw new Error('The result register requires its current or a later filed attempt timetable.');
        if (!plan.timetable) continue;
        const known = db.prepare(
          'SELECT entry,person,event FROM venue_attempt_identities WHERE workspace=? AND attempt=?',
        );
        const record = config.mode === 'ACTIVE' && db.prepare('INSERT INTO venue_attempt_identities VALUES(?,?,?,?,?)');
        for (const { slot } of plan.timetable.attempts.values()) {
          const identity = known.get(config.workspaceId, slot.attemptId);
          if (
            identity &&
            (identity.entry !== slot.entryId || identity.person !== slot.personId || identity.event !== slot.eventId)
          )
            throw new Error('The timetable reassigns an existing attempt to another entry, person, or event.');
          if (!identity && record)
            record.run(config.workspaceId, slot.attemptId, slot.entryId, slot.personId, slot.eventId);
        }
        if (previous?.revision !== plan.timetable.revision && config.mode === 'ACTIVE')
          db.prepare('INSERT INTO venue_attempt_timetables(workspace,scope,revision,digest) VALUES(?,?,?,?)').run(
            config.workspaceId,
            plan.scopeId,
            plan.timetable.revision,
            plan.filing.documentDigest,
          );
      }
    }
    if (config.mode === 'ACTIVE' && config.venueRecordKeys)
      this.#transaction('BEGIN IMMEDIATE', () => config.venueRecordKeys.bind(db));
    this.available = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='venue_result_submissions'").get();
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
    const { manifest } = parseWireJson(row.source_command).payload;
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
  applyIssuedOrder(edition, row, actor) {
    const order = this.config.venueRecordKeys.verifyOrder(row.issuedOrder);
    const { input } = order;
    const { workspaceId, meetId, scopeId } = edition;
    requireValue(
      order.workspaceId === workspaceId && order.meetId === meetId && input.scopeId === scopeId,
      'ENTRY_ORDER_SCOPE_MISMATCH',
    );
    requireAppointment(
      this.db,
      actor,
      this.plans.get(scopeId).scope,
      'RecordDecisionApplication',
      Date.now(),
      'TARGET_OWNER_MANDATE_REQUIRED',
    );
    const baseline = this.get(actor, input.submissionId);
    requireValue(
      baseline.sourceRevision === order.expectedRevision &&
        baseline.venueId === input.venueId &&
        baseline.scopeId === scopeId &&
        baseline.sourceEpoch === input.sourceEpoch &&
        isDeepStrictEqual(baseline.resultOwner, input.resultOwner) &&
        baseline.ruleDependencies.some((dep) => dep.kind === 'RULE' && dep.digest === input.ruleManifestDigest) &&
        (this.entryVersion(workspaceId, input.submissionId, input.entryId) ?? null) === input.resultRevisionId,
      'TARGET_REVISION_STALE',
    );
    const ancestry = order.priorDecisions ?? [];
    const root = ancestry[0]?.decisionId ?? order.decisionId;
    requireValue(
      order.decisionRevision === String(ancestry.length + 1) &&
        new Set([...ancestry.map((prior) => prior.decisionId), order.decisionId]).size === ancestry.length + 1,
      'ENTRY_ORDER_LINEAGE_INVALID',
    );
    const seen = this.db
      .prepare(
        `
      SELECT instruction FROM venue_entry_applications
      WHERE workspace=? AND json_extract(instruction,'$.input.entryId')=? AND
        coalesce(json_extract(instruction,'$.priorDecisions[0].decisionId'),decision)=?
      ORDER BY coalesce(json_array_length(instruction,'$.priorDecisions'),0) DESC LIMIT 1
    `,
      )
      .get(workspaceId, input.entryId, root);
    if (seen) {
      const latest = JSON.parse(seen.instruction);
      const known = [
        ...(latest.priorDecisions ?? []),
        { decisionId: latest.decisionId, proposalDigest: latest.proposalDigest },
      ];
      const supplied = [...ancestry, { decisionId: order.decisionId, proposalDigest: order.proposalDigest }];
      requireValue(isDeepStrictEqual(supplied.slice(0, known.length), known), 'ENTRY_ORDER_SUPERSEDED');
    }
    const key = [workspaceId, order.decisionId, input.effectId];
    const last = this.db
      .prepare(
        'SELECT receipt,instruction,version,submission,CAST(revision AS TEXT) AS applicationRevision FROM venue_entry_applications WHERE workspace=? AND decision=? AND effect=? ORDER BY revision DESC LIMIT 1',
      )
      .get(...key);
    const receipt = row.decisionApplication;
    requireValue(!last || isDeepStrictEqual(JSON.parse(last.instruction), row.issuedOrder), 'ENTRY_ORDER_CONFLICT');
    const lastReceipt = last && JSON.parse(last.receipt);
    const previous = last && {
      receipt: lastReceipt,
      revision: last.applicationRevision,
      status: lastReceipt.status,
      resultRevisionId: last.version,
      submissionId: last.submission,
    };
    if (verifyEntryReport({ order, edition, row, previous, venues: this })) {
      this.db
        .prepare('INSERT INTO venue_entry_applications VALUES(?,?,?,?,?,?,?,?)')
        .run(
          ...key,
          BigInt(receipt.applicationRevision),
          edition.submissionId,
          row.resultRevisionId,
          JSON.stringify(receipt),
          JSON.stringify(row.issuedOrder),
        );
    }
  }
  #readSheets(actor, plan, venue, submissionId, manifest) {
    const { workspaceId, meetId, scopeId, venueId, sourceEpoch } = actor;
    const seenArtifacts = new Set(),
      entries = new Map(),
      versions = new Set();
    const originals = new Map();
    let origin;
    for (const artifact of manifest.artifactRefs) {
      requireValue(!seenArtifacts.has(artifact.digest), 'DUPLICATE_VENUE_ARTIFACT', 422);
      seenArtifacts.add(artifact.digest);
      const file = this.blobs.content(workspaceId, actor.principalId, artifact.digest, plan.scope, artifact.mediaType);
      requireValue(String(file.size) === artifact.sizeBytes, 'VENUE_ARTIFACT_SIZE_MISMATCH');
      if (artifact.mediaType !== sheetType) {
        originals.set(artifact.digest, file);
        continue;
      }
      requireValue(file.size <= 262144, 'VENUE_SHEET_TOO_LARGE', 413);
      const bytes = Buffer.concat([...file.chunks]);
      requireValue(
        'sha256:' + createHash('sha256').update(bytes).digest('hex') === artifact.digest,
        'STORAGE_FAULT',
        503,
      );
      let parsed;
      try {
        parsed = parseWireJson(bytes);
      } catch {
        throw new ApiError(422, 'INVALID_VENUE_SHEET');
      }
      const { entries: rows, ...header } = validateRecord('VenueResultSheet', parsed);
      requireValue(
        header.workspaceId === workspaceId &&
          header.meetId === meetId &&
          header.scopeId === scopeId &&
          header.venueId === venueId &&
          header.sourceEpoch === sourceEpoch &&
          header.submissionId === submissionId &&
          header.registerDigest === plan.registerDigest,
        'VENUE_SHEET_IDENTITY_MISMATCH',
      );
      requireValue(
        !origin ||
          (origin.sourceRevision === header.sourceRevision &&
            origin.previousSubmissionId === header.previousSubmissionId),
        'VENUE_SHEET_LINEAGE_CONFLICT',
      );
      origin = header;
      for (const row of rows) {
        requireValue(
          venue.entries.has(row.entryId) &&
            !entries.has(row.entryId) &&
            !versions.has(row.resultRevisionId) &&
            row.reportedResult.trim().length,
          'INVALID_VENUE_RESULT_ENTRY',
          422,
        );
        const assigned = plan.timetable?.attempts.get(row.attemptId);
        requireValue(
          plan.timetable ? assigned?.slot.entryId === row.entryId : row.attemptId === undefined,
          'ATTEMPT_ASSIGNMENT_REQUIRED',
          422,
        );
        entries.set(row.entryId, row);
        versions.add(row.resultRevisionId);
      }
    }
    requireValue(origin && sameIds(manifest.resultRevisionIds, versions), 'VENUE_RESULT_VERSIONS_UNVERIFIED');
    let externalResult;
    if (venue.external) {
      const matches = manifest.artifactRefs.filter((a) => a.mediaType === 'application/xml');
      requireValue(matches.length === 1, 'EXTERNAL_RESULT_ORIGINAL_REQUIRED', 422);
      const file = originals.get(matches[0].digest);
      requireValue(file.size <= maxOfficialResultBytes, 'EXTERNAL_RESULT_TOO_LARGE', 413);
      const report = readOfficialResult(Buffer.concat([...file.chunks]), venue.external);
      requireValue(report.documentDigest === matches[0].digest, 'STORAGE_FAULT', 503);
      requireValue(report.rows.length === entries.size, 'EXTERNAL_RESULT_ROSTER_MISMATCH', 422);
      for (const { entryId, reportedResult } of report.rows) {
        const row = entries.get(entryId);
        const q = row?.qualification;
        requireValue(
          row?.reportedResult === reportedResult &&
            (!q ||
              (q.status === 'RANKED' &&
                q.sourceDigest === report.documentDigest &&
                q.totalX10 === Math.round(Number(reportedResult) * 10) &&
                q.innerTens === null &&
                q.seriesTotalsX10 === null)),
          'EXTERNAL_RESULT_VALUE_MISMATCH',
          422,
        );
      }
      externalResult = {
        version: report.version,
        documentDigest: report.documentDigest,
        profileDigest: digest(venue.external),
      };
    }
    const referenced = new Set();
    for (const { qualification } of entries.values()) {
      if (qualification) referenced.add(qualification.sourceDigest);
    }
    for (const hash of referenced) {
      const file = originals.get(hash);
      requireValue(file && file.size > 0, 'QUALIFICATION_ORIGINAL_REQUIRED', 422);
      if (hash === externalResult?.documentDigest) continue;
      const actual = createHash('sha256');
      for (const chunk of file.chunks) actual.update(chunk);
      requireValue('sha256:' + actual.digest('hex') === hash, 'STORAGE_FAULT', 503);
    }
    return { origin, entries, externalResult };
  }

  #transaction(begin, operation) {
    if (this.db.isTransaction) return operation();
    this.db.exec(begin);
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  record(actor, cmd, raw) {
    return this.#transaction('BEGIN IMMEDIATE', () => this.#record(actor, cmd, raw));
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
    requireValue(sameIds(manifest.entryIds, venue.entries), 'VENUE_ENTRY_REGISTER_CHANGED');
    const basis = ruleBasis(manifest.dependencies);
    requireValue(
      new Set(manifest.dependencies.map((d) => JSON.stringify([d.kind, d.id]))).size === manifest.dependencies.length &&
        new Set(manifest.unresolvedCaseIds).size === manifest.unresolvedCaseIds.length,
      'DUPLICATE_VENUE_INPUT',
      422,
    );
    const { origin, entries, externalResult } = this.#readSheets(actor, plan, venue, submissionId, manifest);
    const headRow = this.head(actor, scopeId, venueId);
    const head = headRow && JSON.parse(headRow.record);
    requireValue(origin.previousSubmissionId === (head?.submissionId ?? null), 'VENUE_LINEAGE_CHANGED');
    const sameEpoch = head?.sourceEpoch === sourceEpoch;
    if (sameEpoch) {
      requireValue(
        head.externalResult?.profileDigest === externalResult?.profileDigest,
        'EXTERNAL_RESULT_SOURCE_EPOCH_REQUIRED',
      );
      if (externalResult)
        requireValue(
          BigInt(externalResult.version) > BigInt(head.externalResult.version),
          'EXTERNAL_RESULT_VERSION_STALE',
        );
    }
    requireValue(
      !sameEpoch || !head.ownerAttestation || remoteOwner || keys?.isLocal(venue.resultOwner),
      'VENUE_OWNER_ATTESTATION_REQUIRED',
    );
    requireValue(
      BigInt(origin.sourceRevision) === (sameEpoch ? BigInt(head.sourceRevision) + 1n : 1n),
      'VENUE_LINEAGE_CHANGED',
    );
    if (!sameEpoch)
      requireValue(
        !this.db
          .prepare(
            'SELECT 1 FROM venue_result_submissions WHERE workspace=? AND meet=? AND scope=? AND venue=? AND epoch=?',
          )
          .get(workspaceId, meetId, scopeId, venueId, sourceEpoch),
        'VENUE_EPOCH_RETIRED',
      );
    const meetRevision = (BigInt(expectedMeetRevision) + 1n).toString();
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
        venue.entryDigest,
        JSON.stringify(record),
        raw,
      );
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
    this.onSubmission?.(record, entries, actor);
    return ref;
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
    if (
      result &&
      this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='venue_qualification_results'").get()
    ) {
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
    return this.#transaction('BEGIN', () => this.#page(actor, scopeId, params));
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
    let offset = 0;
    const find = this.db.prepare(`SELECT v.version,v.reported FROM venue_result_members m JOIN venue_result_versions v
      ON v.workspace=m.workspace AND v.version=m.version WHERE m.workspace=? AND m.submission=? AND m.entry=?`);
    for (const venueId of ids) {
      const venue = plan.byVenue.get(venueId);
      const count = Math.max(1, venue.entries.size);
      if (offset + count <= start || rows.length === 32) {
        offset += count;
        continue;
      }
      const { record, current, ruleStatus } = this.currentHead(actor, plan, venue);
      const visible = (venue.entries.size ? venue.ordered : [null]).slice(
        Math.max(0, start - offset),
        Math.max(0, start - offset) + 32 - rows.length,
      );
      for (const entryId of visible) {
        const item = entryId && current && find.get(actor.workspaceId, record.submissionId, entryId);
        const state = !record
          ? 'AWAITING_SUBMISSION'
          : !current
            ? 'REGISTER_CHANGED'
            : !entryId
              ? 'NO_ENTRIES_EXPECTED'
              : item
                ? 'RECEIVED'
                : 'MISSING_ENTRY';
        rows.push({
          venueId,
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
        });
      }
      offset += count;
    }
    requireValue(start < offset, 'INVALID_VENUE_PAGE', 400);
    return {
      scopeId,
      registerDigest: plan.registerDigest,
      meetRevision,
      snapshot,
      next: start + rows.length < offset ? String(start + rows.length) : null,
      rows,
    };
  }
}
