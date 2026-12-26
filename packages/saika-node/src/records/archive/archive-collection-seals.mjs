// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Runs on the live ledger: archived capture seals filed against a scheduled run's collection plan.
import { createHash, createPublicKey } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { requireAppointment } from '../../authority-registry.mjs';
import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from '../../wire.mjs';
import { wireDocumentBytes } from '../evidence/blob-store.mjs';
import { decodeSignature, verifySignature } from '../evidence/signed-statement.mjs';

import { readCollectionPlan, readFiledCollection, readRegisteredPlan } from './archive-collection.mjs';

const sealType = 'application/vnd.saika.capture-seal+json';
const notFound = () => new ApiError(404, 'NOT_FOUND');

export class ArchivedCollectionSeals {
  constructor(db, { venueResults }) {
    this.db = db;
    this.venues = venueResults;
    this.available = hasTable(db, 'archived_collection_seals');
  }

  canRecord(actor) {
    if (
      !this.available ||
      !this.db.prepare('SELECT 1 FROM scheduled_run_collections WHERE workspace=? LIMIT 1').get(actor.workspaceId)
    )
      return false;
    try {
      requireAppointment(
        this.db,
        actor,
        this.venues.plans.get(actor.scopeId).scope,
        'SubmitCaptureSeal',
        Date.now(),
        'ARCHIVE_SEAL_MANDATE_REQUIRED',
      );
      return true;
    } catch (error) {
      if (error.code === 'ARCHIVE_SEAL_MANDATE_REQUIRED') return false;
      throw error;
    }
  }

  record(actor, cmd, bytes) {
    const { workspaceId, meetId, venueId, sourceEpoch, scopeId } = actor;
    if (!this.venues.assigned(actor, scopeId)) throw notFound();
    const scope = this.venues.plans.get(scopeId).scope;
    requireAppointment(this.db, actor, scope, 'SubmitCaptureSeal', Date.now(), 'ARCHIVE_SEAL_MANDATE_REQUIRED');
    const { seal } = cmd.payload;
    const originals = seal.evidenceRefs.filter((ref) => ref.kind === 'SOURCE_SNAPSHOT');
    if (cmd.targetId !== seal.sealId || originals.length !== 1)
      throw new ApiError(422, 'ARCHIVED_SEAL_ORIGINAL_REQUIRED');
    const original = wireDocumentBytes(
      this.venues.blobs.content(workspaceId, actor.principalId, originals[0].digest, scope, sealType),
    );
    if (!original?.length) throw new ApiError(422, 'INVALID_ARCHIVED_SEAL');
    if ('sha256:' + createHash('sha256').update(original).digest('hex') !== originals[0].digest)
      throw new ApiError(422, 'ARCHIVED_SEAL_DIGEST_MISMATCH');
    /** @type {any} The seal paper is checked field by field below. */
    let paper;
    try {
      paper = parseWireJson(original);
    } catch {
      throw new ApiError(422, 'INVALID_ARCHIVED_SEAL');
    }
    const statement = paper?.statement;
    if (
      !statement ||
      statement.workspaceId !== workspaceId ||
      statement.meetId !== meetId ||
      statement.sourceInstanceId !== venueId ||
      seal.sourceGeneration !== sourceEpoch ||
      !isDeepStrictEqual(statement.seal, {
        ...seal,
        evidenceRefs: seal.evidenceRefs.filter((ref) => ref !== originals[0]),
      })
    )
      throw new ApiError(422, 'ARCHIVED_SEAL_SOURCE_MISMATCH');
    const filing = this.db
      .prepare(
        'SELECT case_id AS caseId,digest AS planDigest FROM scheduled_run_collections WHERE workspace=? AND plan=?',
      )
      .get(workspaceId, validateRecord('Id', statement.planId));
    if (!filing) throw notFound();
    const { plan, segments } = readRegisteredPlan(() => readCollectionPlan(this.db, actor, filing));
    const segment = segments.get(seal.segmentId)?.segment;
    if (
      plan.scopeId !== scopeId ||
      !segment ||
      segment.sourceInstanceId !== venueId ||
      segment.sourceGeneration !== sourceEpoch ||
      segment.streamId !== seal.streamId ||
      segment.firstSeq !== seal.firstSeq ||
      !segment.closureBasisAllowed.includes(seal.basis)
    )
      throw new ApiError(409, 'ARCHIVED_SEAL_OUTSIDE_PLAN');
    const key = plan.sealPublicKeys?.[seal.segmentId];
    let valid = false;
    if (typeof key === 'string' && typeof paper.signature === 'string') {
      try {
        const publicKey = createPublicKey(key);
        const sig = decodeSignature(paper.signature, 'base64', 'exact');
        valid =
          publicKey.asymmetricKeyType === 'ed25519' &&
          verifySignature(Buffer.from('saika.archived-collection-seal.v1\n' + digest(statement)), publicKey, sig);
      } catch {
        valid = false;
      }
    }
    if (!valid) throw new ApiError(422, 'ARCHIVED_SEAL_SIGNATURE_UNVERIFIED');
    for (const ref of statement.seal.evidenceRefs)
      this.venues.blobs.content(workspaceId, actor.principalId, ref.digest, scope);
    const previous = this.db
      .prepare(
        'SELECT record FROM archived_collection_seals WHERE workspace=? AND plan=? AND segment=? ORDER BY revision DESC LIMIT 1',
      )
      .get(workspaceId, plan.planId, seal.segmentId);
    const head = previous && JSON.parse(previous.record);
    if (
      seal.supersedesSealId !== (head?.sealId ?? null) ||
      BigInt(seal.sealRevision) !== BigInt(head?.sealRevision ?? 0) + 1n ||
      (head && BigInt(seal.finalSeq) < BigInt(head.finalSeq)) ||
      this.db
        .prepare('SELECT 1 FROM archived_collection_seals WHERE workspace=? AND id=?')
        .get(workspaceId, seal.sealId)
    )
      throw new ApiError(409, 'ARCHIVED_SEAL_REVISION_CONFLICT');
    this.db
      .prepare('INSERT INTO archived_collection_seals VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(
        workspaceId,
        seal.sealId,
        plan.planId,
        seal.segmentId,
        venueId,
        sourceEpoch,
        scopeId,
        BigInt(seal.sealRevision),
        JSON.stringify(seal),
        bytes,
      );
    return resourceRef('ledger-outcomes', seal.sealId);
  }

  owned(actor, id) {
    if (!this.available || !this.venues.assigned(actor, actor.scopeId)) throw notFound();
    const row = this.db
      .prepare(
        `SELECT s.segment,s.record,p.case_id AS caseId,p.digest AS planDigest
      FROM archived_collection_seals s JOIN scheduled_run_collections p USING(workspace,plan)
      WHERE s.workspace=? AND s.scope=? AND s.venue=? AND s.epoch=? AND s.id=?`,
      )
      .get(actor.workspaceId, actor.scopeId, actor.venueId, actor.sourceEpoch, id);
    if (!row) throw notFound();
    return row;
  }

  get(actor, id) {
    const seal = JSON.parse(this.owned(actor, id).record);
    return validateRecord('LedgerOutcome', {
      resourceId: id,
      resourceKind: 'CaptureSeal',
      revision: seal.sealRevision,
      recordDigest: digest(seal),
      state: 'FILED',
      relatedRefs: [],
      blockingConditionIds: [],
    });
  }

  list(actor, after, limit, caseId) {
    if (!this.available || !this.venues.assigned(actor, actor.scopeId)) return [];
    return this.db
      .prepare(
        `SELECT s.id FROM archived_collection_seals s JOIN scheduled_run_collections p USING(workspace,plan)
      WHERE s.workspace=? AND s.scope=? AND s.venue=? AND s.epoch=? AND s.id>? AND (? IS NULL OR p.case_id=?)
      ORDER BY s.id LIMIT ?`,
      )
      .all(actor.workspaceId, actor.scopeId, actor.venueId, actor.sourceEpoch, after ?? '', caseId, caseId, limit)
      .map((r) => r.id);
  }

  request(actor, id) {
    const row = this.owned(actor, id);
    const report = readRegisteredPlan(() => readFiledCollection(this.db, actor, row));
    const latest = report.sources.find((item) => item.segment.segmentId === row.segment)?.recoveryRequest;
    if (!latest || latest.sealId !== id) throw new ApiError(409, 'ARCHIVED_SEAL_SUPERSEDED');
    return latest;
  }
}
