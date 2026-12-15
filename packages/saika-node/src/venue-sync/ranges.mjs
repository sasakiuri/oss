// SPDX-License-Identifier: MIT
// @ts-check
// Consecutive sequence numbers have the same difference from their ordered row number.
const retainedRanges = `SELECT sender,epoch,MIN(seq) AS first_seq,MAX(seq) AS last_seq
  FROM (SELECT sender,epoch,seq,seq-ROW_NUMBER() OVER (PARTITION BY sender,epoch ORDER BY seq) AS run FROM venue_events)
  GROUP BY sender,epoch,run`;

function hasRanges(db) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='venue_ranges'").get();
}

export function installVenueRanges(db) {
  if (hasRanges(db)) return;
  db.exec(`SAVEPOINT install_venue_ranges;
    CREATE TABLE venue_ranges (
      sender TEXT NOT NULL, epoch TEXT NOT NULL, first_seq INTEGER NOT NULL CHECK(first_seq>0),
      last_seq INTEGER NOT NULL CHECK(last_seq>=first_seq), PRIMARY KEY(sender,epoch,first_seq)
    ) STRICT;
    INSERT INTO venue_ranges ${retainedRanges};
    CREATE INDEX venue_range_ends ON venue_ranges(sender,epoch,last_seq);
    CREATE TRIGGER extend_venue_ranges AFTER INSERT ON venue_events BEGIN
      INSERT INTO venue_ranges(sender,epoch,first_seq,last_seq) VALUES(
        NEW.sender,NEW.epoch,
        COALESCE((SELECT first_seq FROM venue_ranges WHERE sender=NEW.sender AND epoch=NEW.epoch AND last_seq=NEW.seq-1),NEW.seq),
        COALESCE((SELECT last_seq FROM venue_ranges WHERE sender=NEW.sender AND epoch=NEW.epoch AND first_seq=NEW.seq+1),NEW.seq)
      ) ON CONFLICT(sender,epoch,first_seq) DO UPDATE SET last_seq=excluded.last_seq;
      DELETE FROM venue_ranges WHERE sender=NEW.sender AND epoch=NEW.epoch AND first_seq=NEW.seq+1;
    END;
    RELEASE install_venue_ranges`);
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
