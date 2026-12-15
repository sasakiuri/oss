// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';

import { readCollectionPlan, readFiledCollection } from './archive-collection.mjs';
import { readArchivedIssuedDecision } from './archive-issued-decision.mjs';
import { requireAppointment } from './authority-registry.mjs';
import { authorityPayloadDigest as digest, containsScope, receiptScopeKey } from './procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

// The organizer applies the run effect. The procedure official records any accompanying office obligations.
export function scheduledChanges(proposal) {
  const changes = proposal.effects.filter((effect) => effect.kind === 'CHANGE_LIFECYCLE');
  if (!changes.length || new Set(changes.map((effect) => effect.payload.runId)).size !== changes.length) return null;
  for (const effect of proposal.effects) {
    if (
      effect.kind === 'MANUAL_OUTCOME_ONLY' &&
      effect.target.targetKind === 'PROCEDURE' &&
      effect.target.targetId === proposal.caseId
    )
      continue;
    if (
      effect.kind !== 'CHANGE_LIFECYCLE' ||
      effect.target.targetKind !== 'RUN' ||
      effect.target.targetId !== effect.payload.runId ||
      !(effect.payload.action === 'CANCEL' || (changes.length === 1 && effect.payload.action === 'POSTPONE'))
    )
      return null;
  }
  return changes;
}

export class ScheduledRuns {
  constructor(db, config, readOnly) {
    this.db = db;
    this.config = config;
    this.hasPostponements =
      !readOnly || !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='scheduled_run_postponements'").get();
    if (!readOnly) {
      db.exec(`CREATE TABLE IF NOT EXISTS scheduled_runs (
        workspace TEXT NOT NULL, meet TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, epoch TEXT NOT NULL,
        scope TEXT NOT NULL CHECK(json_valid(scope)), planned TEXT NOT NULL CHECK(json_valid(planned)),
        PRIMARY KEY(workspace,id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS scheduled_run_cancellations (
        workspace TEXT NOT NULL, id TEXT NOT NULL, decision TEXT NOT NULL, command TEXT NOT NULL,
        record TEXT NOT NULL CHECK(json_valid(record)), PRIMARY KEY(workspace,id),
        FOREIGN KEY(workspace,id) REFERENCES scheduled_runs(workspace,id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS scheduled_run_postponements (
        workspace TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
        decision TEXT NOT NULL, command TEXT NOT NULL, record TEXT NOT NULL CHECK(json_valid(record)),
        PRIMARY KEY(workspace,id,revision), FOREIGN KEY(workspace,id) REFERENCES scheduled_runs(workspace,id)
      ) STRICT;`);
      db.exec(`CREATE TABLE IF NOT EXISTS scheduled_run_collections (
        workspace TEXT NOT NULL, id TEXT NOT NULL, plan TEXT NOT NULL, revision TEXT NOT NULL,
        case_id TEXT NOT NULL, digest TEXT NOT NULL, boundary_command TEXT NOT NULL REFERENCES commands(id),
        PRIMARY KEY(workspace,id), UNIQUE(workspace,plan), FOREIGN KEY(workspace,id) REFERENCES scheduled_runs(workspace,id)
      ) STRICT`);
      for (const table of [
        'scheduled_runs',
        'scheduled_run_cancellations',
        'scheduled_run_postponements',
        'scheduled_run_collections',
      ])
        for (const op of ['UPDATE', 'DELETE'])
          db.exec(`CREATE TRIGGER IF NOT EXISTS preserve_${table}_${op} BEFORE ${op} ON ${table}
            BEGIN SELECT RAISE(ABORT,'Immutable schedule record'); END`);
      for (const { scope, run, collectionPlan } of config.scheduledRuns ?? []) {
        validateRecord('Scope', scope);
        validateRecord('RunRecord', run);
        const owner = validateRecord('Id', config.nodeId),
          epoch = validateRecord('Id', config.ownerEpoch);
        if (
          scope.meetId !== config.meetId ||
          (scope.cellIds.length && !scope.cellIds.includes(run.cellId)) ||
          run.state !== 'PLANNED' ||
          run.lifecycleEpoch !== '0' ||
          run.controlRevision !== '0'
        )
          throw new Error('The imported schedule must identify an initial planned run in this meet.');
        db.prepare('INSERT INTO scheduled_runs VALUES(?,?,?,?,?,?,?) ON CONFLICT(workspace,id) DO NOTHING').run(
          config.workspaceId,
          config.meetId,
          run.runId,
          owner,
          epoch,
          JSON.stringify(scope),
          JSON.stringify(run),
        );
        const existing = this.row(run.runId);
        if (
          !isDeepStrictEqual(JSON.parse(existing.planned), run) ||
          !isDeepStrictEqual(JSON.parse(existing.scope), scope) ||
          existing.owner !== owner ||
          existing.epoch !== epoch
        )
          throw new Error('Scheduled run identity already assigned.');
        if (collectionPlan) this.registerCollection(existing, collectionPlan);
      }
    }
    this.available =
      !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='scheduled_runs'").get() &&
      !!db
        .prepare('SELECT 1 FROM scheduled_runs WHERE workspace=? AND meet=? LIMIT 1')
        .get(config.workspaceId, config.meetId);
  }

  registerCollection(row, { caseId, planDigest }) {
    validateRecord('Id', caseId);
    validateRecord('Digest', planDigest);
    const current = this.db
      .prepare('SELECT case_id,digest FROM scheduled_run_collections WHERE workspace=? AND id=?')
      .get(row.workspace, row.id);
    if (current) {
      if (current.case_id !== caseId || current.digest !== planDigest)
        throw new Error('This run already has a different collection plan.');
      return;
    }
    const run = JSON.parse(row.record ?? row.planned);
    const { plan, scope } = readCollectionPlan(this.db, this.config, { caseId, planDigest });
    validateRecord('Counter', plan.revision);
    const register = this.config.venueResultRegisters?.find((r) => r.scopeId === plan.scopeId);
    const runScope = receiptScopeKey(JSON.parse(row.scope));
    if (
      run.state !== 'PLANNED' ||
      plan.runId !== run.runId ||
      receiptScopeKey(scope) !== runScope ||
      !register ||
      receiptScopeKey(register.scope) !== runScope
    )
      throw new Error(
        'The plan filing and input register must identify the scheduled run and its scope before it starts.',
      );
    // Capture the last committed command at adoption; earlier originals cannot demonstrate reception under this plan.
    this.db
      .prepare(
        `INSERT INTO scheduled_run_collections VALUES(?,?,?,?,?,?,(SELECT id FROM commands ORDER BY rowid DESC LIMIT 1))`,
      )
      .run(row.workspace, row.id, plan.planId, plan.revision, caseId, planDigest);
  }

  collection(actor, id) {
    const run = this.read(actor, id);
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='scheduled_run_collections'").get())
      throw new ApiError(404, 'NOT_FOUND');
    const filing = this.db
      .prepare(
        `SELECT p.case_id AS caseId,p.digest AS planDigest,p.revision,c.rowid AS afterOrder
      FROM scheduled_run_collections p JOIN commands c ON c.id=p.boundary_command WHERE p.workspace=? AND p.id=?`,
      )
      .get(actor.workspaceId, id);
    if (!filing) throw new ApiError(404, 'NOT_FOUND');
    return {
      runId: id,
      runState: run.state,
      revision: filing.revision,
      ...readFiledCollection(this.db, this.config, filing, filing.afterOrder),
    };
  }

  row(id) {
    const row = this.db
      .prepare(
        `SELECT p.*,c.record,c.decision FROM scheduled_runs p LEFT JOIN scheduled_run_cancellations c USING(workspace,id)
      WHERE p.workspace=? AND p.meet=? AND p.id=?`,
      )
      .get(this.config.workspaceId, this.config.meetId, id);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    if (!row.record && this.hasPostponements) {
      const latest = this.db
        .prepare(
          'SELECT record,decision FROM scheduled_run_postponements WHERE workspace=? AND id=? ORDER BY revision DESC LIMIT 1',
        )
        .get(this.config.workspaceId, id);
      if (latest) Object.assign(row, latest);
    }
    return row;
  }

  checkOrder(proposal, current, manifest, changes) {
    if (
      current.caseKind !== 'SCHEDULE_VARIATION' ||
      proposal.affectedTargets.some(
        (target) =>
          target.ownerNodeId !== this.config.nodeId ||
          target.ownerEpoch !== this.config.ownerEpoch ||
          (target.targetKind === 'PROCEDURE' && target.expectedRevision !== current.caseRevision),
      )
    )
      throw new ApiError(409, 'SCHEDULED_RUN_NOT_CURRENT');
    for (const change of changes) {
      const row = this.row(change.payload.runId);
      const planned = JSON.parse(row.record ?? row.planned);
      if (
        !containsScope(proposal.scope, JSON.parse(row.scope)) ||
        manifest.manifestId !== planned.ruleManifestId ||
        planned.state === 'CANCELLED' ||
        change.target.ownerNodeId !== row.owner ||
        change.target.ownerEpoch !== row.epoch ||
        change.payload.expectedLifecycleEpoch !== planned.lifecycleEpoch ||
        change.target.expectedRevision !== planned.controlRevision
      )
        throw new ApiError(409, 'SCHEDULED_RUN_NOT_CURRENT');
    }
  }

  read(actor, id) {
    if (!this.available) throw new ApiError(404, 'NOT_FOUND');
    const row = this.row(id);
    this.authorize(actor, row);
    return JSON.parse(row.record ?? row.planned);
  }

  authorize(actor, row) {
    const mandate = requireAppointment(
      this.db,
      actor,
      JSON.parse(row.scope),
      'ChangeRunLifecycle',
      Date.now(),
      'LIFECYCLE_AUTHORITY_REQUIRED',
    );
    if (actor.permission !== 'schedule-organizer' || mandate.role !== 'ORGANIZER')
      throw new ApiError(403, 'LIFECYCLE_AUTHORITY_REQUIRED');
  }

  list(actor, after, limit) {
    if (!this.available) return [];
    const ids = [];
    for (const row of this.db
      .prepare('SELECT id,scope FROM scheduled_runs WHERE workspace=? AND meet=? AND id>? ORDER BY id')
      .iterate(actor.workspaceId, actor.meetId, after ?? '')) {
      try {
        this.authorize(actor, row);
      } catch (e) {
        if (e.code === 'LIFECYCLE_AUTHORITY_REQUIRED') continue;
        throw e;
      }
      ids.push(row.id);
      if (ids.length === limit) break;
    }
    return ids;
  }

  change(actor, cmd, bytes) {
    const { runId, action, expectedLifecycleEpoch, decisionId, reason } = cmd.payload;
    if (cmd.targetId !== runId || !reason.trim()) throw new ApiError(422, 'INVALID_RUN_CHANGE');
    const row = this.row(runId),
      planned = JSON.parse(row.record ?? row.planned);
    this.authorize(actor, row);
    if (row.owner !== this.config.nodeId || row.epoch !== this.config.ownerEpoch)
      throw new ApiError(409, 'TARGET_OWNER_STALE');
    const missingOrder = action === 'CANCEL' ? 'SCHEDULED_CANCELLATION_REQUIRED' : 'SCHEDULED_POSTPONEMENT_REQUIRED';
    if (!['CANCEL', 'POSTPONE'].includes(action) || !decisionId) throw new ApiError(409, missingOrder);
    if (
      planned.state === 'CANCELLED' ||
      expectedLifecycleEpoch !== planned.lifecycleEpoch ||
      cmd.expectedControlRevision !== planned.controlRevision
    )
      throw new ApiError(409, 'SCHEDULED_RUN_NOT_CURRENT');
    if (
      !this.db
        .prepare("SELECT 1 FROM procedure_records WHERE workspace=? AND kind='decisions' AND id=?")
        .get(actor.workspaceId, decisionId)
    )
      throw new ApiError(409, missingOrder);
    const { decision, current, status } = readArchivedIssuedDecision(this.db, actor, decisionId);
    const change = scheduledChanges(decision.proposal)?.find((effect) => effect.payload.runId === runId);
    if (
      !current ||
      !change ||
      change.payload.action !== action ||
      change.payload.expectedLifecycleEpoch !== expectedLifecycleEpoch ||
      change.target.expectedRevision !== planned.controlRevision ||
      change.target.ownerNodeId !== row.owner ||
      change.target.ownerEpoch !== row.epoch ||
      status.stayedEffectIds.includes(change.effectId) ||
      !status.pendingTargetIds.includes(runId)
    )
      throw new ApiError(409, missingOrder);
    const next = validateRecord('RunRecord', {
      ...planned,
      state: action === 'CANCEL' ? 'CANCELLED' : 'POSTPONED',
      lifecycleEpoch: String(BigInt(expectedLifecycleEpoch) + 1n),
      controlRevision: String(BigInt(planned.controlRevision) + 1n),
    });
    if (action === 'CANCEL')
      this.db
        .prepare('INSERT INTO scheduled_run_cancellations VALUES(?,?,?,?,?)')
        .run(actor.workspaceId, runId, decisionId, cmd.commandId, JSON.stringify(next));
    else
      this.db
        .prepare('INSERT INTO scheduled_run_postponements VALUES(?,?,?,?,?,?)')
        .run(actor.workspaceId, runId, BigInt(next.controlRevision), decisionId, cmd.commandId, JSON.stringify(next));
    const receipt = validateRecord('ApplicationReceipt', {
      decisionId,
      decisionRevision: decision.decisionRevision,
      proposalDigest: decision.proposal.proposalDigest,
      targetSetDigest: digest(decision.proposal.affectedTargets),
      effectId: change.effectId,
      targetId: runId,
      ownerNodeId: row.owner,
      ownerEpoch: row.epoch,
      applicationRevision: '1',
      resultingRevision: next.controlRevision,
      status: 'APPLIED',
      evidenceRefs: [],
    });
    const now = new Date().toISOString(),
      caseId = decision.proposal.caseId;
    this.db
      .prepare('INSERT INTO procedure_commands VALUES(?,?,?,?,?,?,?)')
      .run(actor.workspaceId, caseId, cmd.commandId, actor.personId, actor.principalId, now, bytes);
    this.db
      .prepare('INSERT INTO procedure_records VALUES(?,?,?,?,?,?,?,?)')
      .run(
        actor.workspaceId,
        caseId,
        'application-receipts',
        cmd.commandId,
        1,
        actor.personId,
        now,
        JSON.stringify(receipt),
      );
    const statusRevision = String(BigInt(status.statusRevision) + 1n);
    const nextStatus = validateRecord('DecisionStatus', {
      ...status,
      statusRevision,
      pendingTargetIds: status.pendingTargetIds.filter((id) => id !== runId),
    });
    this.db
      .prepare('INSERT INTO procedure_records VALUES(?,?,?,?,?,?,?,?)')
      .run(
        actor.workspaceId,
        caseId,
        'decision-status',
        decisionId,
        BigInt(statusRevision),
        actor.personId,
        now,
        JSON.stringify(nextStatus),
      );
    return resourceRef('runs', runId);
  }
}
