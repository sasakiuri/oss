// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { hasTable } from '../ledger/ledger-transaction.mjs';

// Consecutive sequence numbers have the same difference from their ordered row number.
const retainedRanges = `SELECT sender,epoch,MIN(seq) AS first_seq,MAX(seq) AS last_seq
  FROM (SELECT sender,epoch,seq,seq-ROW_NUMBER() OVER (PARTITION BY sender,epoch ORDER BY seq) AS run FROM venue_events)
  GROUP BY sender,epoch,run`;

function hasRanges(db) {
  return hasTable(db, 'venue_ranges');
}

export function pendingAtPosition(contiguous, highest, confirmed, cutoff = highest) {
  if (contiguous !== highest || confirmed > highest) return null;
  return String(cutoff > confirmed ? cutoff - confirmed : 0n);
}

export function readVenueStreams(db) {
  // Read-only archives created before the range index was introduced still expose their original markers.
  const legacy = hasRanges(db) ? '' : `WITH venue_ranges AS (${retainedRanges})`;
  return db
    .prepare(
      `${legacy}
      SELECT i.node,i.epoch,i.active,i.is_local AS isLocal,
        CAST(COALESCE(r.last_seq,0) AS TEXT) AS persistedThrough,
        CAST(COALESCE((SELECT MAX(seq) FROM venue_events WHERE sender=i.node AND epoch=i.epoch),0) AS TEXT) AS highestStoredSeq
      FROM venue_identities i LEFT JOIN venue_ranges r ON r.sender=i.node AND r.epoch=i.epoch AND r.first_seq=1
      ORDER BY i.node,i.epoch`,
    )
    .all();
}
