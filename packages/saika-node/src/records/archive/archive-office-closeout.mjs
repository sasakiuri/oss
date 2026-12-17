// SPDX-License-Identifier: MIT
// @ts-check
// The office inventory runs on a verified archive snapshot (office-closeout.mjs) and on the live ledger when a meet
// closure is recorded.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { measureOriginal } from '../../client/office-upload.mjs';
import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { pendingAtPosition, readVenueStreams } from '../../venue-sync/ranges.mjs';
import { RecordIntegrityError, validateRecord } from '../../wire.mjs';
import { BlobStore, wireDocumentBytes } from '../evidence/blob-store.mjs';

import { inspectArchive } from './archive-snapshot.mjs';
import { caseDispositionSummary, meetCaseDispositions, officeCommandFrontier } from './meet-case-dispositions.mjs';

function caseInventory(db, workspace, meet) {
  const projected = hasTable(db, 'procedure_case_changes');
  const changes = projected
    ? `LEFT JOIN procedure_case_changes c ON c.workspace=r.workspace AND c.case_id=r.case_id
    AND c.revision=(SELECT MAX(h.revision) FROM procedure_case_changes h WHERE h.workspace=r.workspace AND h.case_id=r.case_id)`
    : '';
  const record = projected ? 'COALESCE(c.record,r.record)' : 'r.record';
  const groups = db
    .prepare(
      `SELECT json_extract(${record},'$.lifecycle') AS lifecycle,
    json_extract(${record},'$.closureRecord.closure') AS closure, COUNT(*) AS count
    FROM case_receipts r ${changes} WHERE r.workspace=? AND r.meet_id=? GROUP BY lifecycle,closure ORDER BY lifecycle,closure`,
    )
    .all(workspace, meet);
  const resolved = groups
    .filter((g) => g.lifecycle === 'CLOSED' && g.closure === 'RESOLVED')
    .reduce((n, g) => n + g.count, 0);
  const withdrawalsAccepted =
    groups.find((g) => g.lifecycle === 'CLOSED' && g.closure === 'WITHDRAWAL_ACCEPTED')?.count ?? 0;
  const inadmissible = groups.find((g) => g.lifecycle === 'CLOSED' && g.closure === 'INADMISSIBLE')?.count ?? 0;
  const total = groups.reduce((n, g) => n + g.count, 0);
  return {
    total,
    resolved,
    ...(withdrawalsAccepted && { withdrawalsAccepted }),
    ...(inadmissible && { inadmissible }),
    requiringReview: total - resolved - withdrawalsAccepted - inadmissible,
    byDisposition: groups,
  };
}

function exchangeInventory(db) {
  if (!hasTable(db, 'venue_identities')) return { state: 'NO_EXCHANGE_RECORDED' };
  const streams = readVenueStreams(db),
    local = streams.find((s) => s.active && s.isLocal);
  const cut =
    local &&
    hasTable(db, 'venue_transport_status') &&
    db
      .prepare('SELECT state,destinations FROM venue_transport_status WHERE node=? AND epoch=?')
      .get(local.node, local.epoch);
  if (!cut) return { state: 'DESTINATIONS_UNKNOWN' };
  const receipt = db.prepare(
    'SELECT CAST(through_seq AS TEXT) AS n FROM venue_receipts WHERE sender=? AND source_epoch=? AND receiver=? AND receiver_epoch=?',
  );
  const destinations = JSON.parse(cut.destinations)
    .map(({ nodeId, epoch }) => {
      const confirmed = receipt.get(local.node, local.epoch, nodeId, epoch)?.n ?? '0';
      return {
        nodeId,
        epoch,
        confirmedThrough: confirmed,
        pending: pendingAtPosition(BigInt(local.persistedThrough), BigInt(local.highestStoredSeq), BigInt(confirmed)),
      };
    })
    .sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  const gaps = streams.filter((s) => s.active && s.persistedThrough !== s.highestStoredSeq).length;
  const holds = db.prepare('SELECT COUNT(*) AS n FROM venue_holds').get().n;
  const identityConflicts = hasTable(db, 'venue_identity_conflicts')
    ? db
        .prepare(
          'SELECT COUNT(*) AS n FROM venue_identity_conflicts c JOIN venue_identities i USING(node,epoch) WHERE i.active=1',
        )
        .get().n
    : 0;
  const pending = destinations.some((d) => d.pending !== '0') || gaps > 0 || holds > 0 || identityConflicts > 0;
  return {
    state: pending ? 'REVIEW_REQUIRED' : 'REGISTERED_CUT_RECONCILED',
    localNodeId: local.node,
    localEpoch: local.epoch,
    through: local.persistedThrough,
    transportState: cut.state,
    destinations,
    streamsWithGaps: gaps,
    transportHolds: holds,
    identityConflicts,
  };
}

function readFieldRegister(db, workspaceId, meetId, registerDigest) {
  const blobs = new BlobStore(db, { readOnly: true });
  const find = db.prepare(
    `SELECT owner,scope FROM blob_uploads WHERE workspace=? AND state='VERIFIED' AND expected_digest=?
    AND json_extract(scope,'$.meetId')=? AND (?=0 OR json_extract(scope,'$.coverage')='MEET') LIMIT 1`,
  );
  function filed(digest, meetWide = false) {
    validateRecord('Digest', digest);
    const row = find.get(workspaceId, digest, meetId, Number(meetWide));
    if (!row) throw new RecordIntegrityError('Field register original is missing from this meet archive: ' + digest);
    return blobs.content(workspaceId, row.owner, digest, JSON.parse(row.scope));
  }
  function readJson(digest, meetWide = false) {
    const bytes = wireDocumentBytes(filed(digest, meetWide));
    if (!bytes) throw new RecordIntegrityError('The filed field record exceeds the wire record size limit.');
    return parseWireJson(bytes);
  }
  /** @type {any} The index is checked field by field below. */
  const index = readJson(registerDigest, true);
  if (
    index?.format !== 'saika-field-closeout-v1' ||
    index.workspaceId !== workspaceId ||
    index.meetId !== meetId ||
    Object.keys(index).some((key) => !['format', 'workspaceId', 'meetId', 'runs', 'claims', 'evidence'].includes(key))
  )
    throw new RecordIntegrityError('The field register does not identify this workspace and meet.');
  /** @returns {[string, string][]} */
  function entries(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new RecordIntegrityError('Expected a field register index by identifier.');
    return Object.entries(value).map(([id, digest]) => [validateRecord('Id', id), validateRecord('Digest', digest)]);
  }
  const evidence = new Map(entries(index.evidence));
  for (const digest of evidence.values()) filed(digest);
  const runs = entries(index.runs).map(([runId, digest]) => {
    const record = validateRecord('RunRecord', readJson(digest));
    if (record.runId !== runId) throw new RecordIntegrityError('Filed run identifier differs from its register entry.');
    return {
      runId,
      digest,
      state: record.state,
      lifecycleEpoch: record.lifecycleEpoch,
      controlRevision: record.controlRevision,
    };
  });
  const claims = entries(index.claims).map(([claimId, digest]) => {
    const record = validateRecord('ResourceClaim', readJson(digest));
    if (record.claimId !== claimId)
      throw new RecordIntegrityError('Filed claim identifier differs from its register entry.');
    const { resourceId, claimEpoch, revision, state, applicationEvidenceIds } = record;
    const unfiledEvidenceIds = applicationEvidenceIds.filter((id) => !evidence.has(id));
    return { claimId, digest, resourceId, claimEpoch, revision, state, applicationEvidenceIds, unfiledEvidenceIds };
  });
  return {
    registerDigest,
    runs,
    claims,
    evidence: index.evidence,
    runsNotEnded: runs.filter((r) => r.state !== 'ENDED').map((r) => r.runId),
    claimsRequiringReview: claims
      .filter((c) => c.state !== 'RELEASED' || !c.applicationEvidenceIds.length || c.unfiledEvidenceIds.length)
      .map((c) => c.claimId),
  };
}

export function archivedOfficeInventory(db, { workspaceId, meetId }, fieldRegisterDigest, dispositionIds) {
  const cases = caseInventory(db, workspaceId, meetId),
    exchange = exchangeInventory(db);
  const uploads = db
    .prepare(
      "SELECT state,COUNT(*) AS count FROM blob_uploads WHERE workspace=? AND state IN ('OPEN','FAILED') GROUP BY state ORDER BY state",
    )
    .all(workspaceId);
  const activeEvidenceHolds = hasTable(db, 'evidence_holds')
    ? db
        .prepare(
          `SELECT COUNT(*) AS n FROM evidence_holds h WHERE h.workspace=? AND h.meet=? AND h.revision=1
    AND NOT EXISTS(SELECT 1 FROM evidence_holds r WHERE r.workspace=h.workspace AND r.id=h.id AND r.revision=2)`,
        )
        .get(workspaceId, meetId).n
    : 0;
  const fieldResources =
    fieldRegisterDigest === undefined
      ? 'SEPARATE_FIELD_RECORD_REQUIRED'
      : readFieldRegister(db, workspaceId, meetId, fieldRegisterDigest);
  const inventory = { cases, exchange, uploads, activeEvidenceHolds, fieldResources };
  if (dispositionIds !== undefined) {
    if (!fieldRegisterDigest)
      throw new RecordIntegrityError('The final field register is required for a meet closeout.');
    inventory.meetCloseout = {
      caseDispositions: caseDispositionSummary(meetCaseDispositions(db, workspaceId, meetId, dispositionIds)),
      commandFrontier: officeCommandFrontier(db),
      venueStreams: hasTable(db, 'venue_identities') ? readVenueStreams(db) : [],
    };
  }
  return inventory;
}

export async function inspectMeetDispositions(archive, expectedSha256, ids) {
  if (!expectedSha256) throw new Error('Supply the independently retained archive SHA-256.');
  const { report } = await inspectArchive(archive, expectedSha256, (db, identity) =>
    meetCaseDispositions(db, identity.workspaceId, identity.meetId, ids),
  );
  return report;
}

/**
 * Builds the records office closeout statement of an archive pinned by `expectedSha256`: its verified originals,
 * the collected copies `originals` (each must be a verified original of the meet's workspace), the field register
 * `fieldRegisterDigest` and the case dispositions `dispositionIds` (archivedOfficeInventory).
 * @param {string} archive
 * @param {string} expectedSha256
 * @param {{ originals?: string[], fieldRegisterDigest?: string, dispositionIds?: string[] }} [inputs]
 */
export async function inspectOfficeCloseout(
  archive,
  expectedSha256,
  { originals: originalFiles = [], fieldRegisterDigest, dispositionIds } = {},
) {
  if (!expectedSha256) throw new Error('Supply the independently retained archive SHA-256.');
  const digests = new Set();
  for (const filename of originalFiles) {
    const file = await open(filename, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      digests.add((await measureOriginal(file)).expectedDigest);
    } finally {
      await file.close();
    }
  }
  const { manifest, report: officeInventory } = await inspectArchive(archive, expectedSha256, (db, identity) => {
    const verified = db.prepare(
      "SELECT 1 FROM blob_uploads WHERE workspace=? AND expected_digest=? AND state='VERIFIED' LIMIT 1",
    );
    const missing = [...digests].find((digest) => !verified.get(identity.workspaceId, digest));
    if (missing) throw new Error('Collected original is missing from the archive: ' + missing);
    return archivedOfficeInventory(db, identity, fieldRegisterDigest, dispositionIds);
  });
  return {
    format: 'saika-office-closeout-v1',
    workspaceId: manifest.metadata.workspaceId,
    meetId: manifest.metadata.meetId,
    archiveSha256: manifest.file.sha256,
    verifiedOriginals: manifest.metadata.verifiedBlobs,
    ...(digests.size && {
      collectedOriginals: {
        distinctContents: digests.size,
        listSha256: createHash('sha256')
          .update([...digests].sort().join('\n'))
          .digest('hex'),
      },
    }),
    ...officeInventory,
  };
}
