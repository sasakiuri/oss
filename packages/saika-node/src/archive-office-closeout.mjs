// SPDX-License-Identifier: MIT
import { pendingAtPosition, readVenueStreams } from './venue-sync/ranges.mjs';

function hasTable(db, table) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
}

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

export function archivedOfficeInventory(db, { workspaceId, meetId }) {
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
  return { cases, exchange, uploads, activeEvidenceHolds, fieldResources: 'SEPARATE_FIELD_RECORD_REQUIRED' };
}
