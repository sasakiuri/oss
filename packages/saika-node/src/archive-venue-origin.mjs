// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { digest, streamId } from './venue-sync/wire.mjs';
import { validateRecord } from './wire.mjs';

// Compare retained case markers. Each hash entry has fixed-length content and a delimited sequence number.
export function readArchivedOrigin(db, { workspaceId, meetId }, { nodeId, epoch, sender, through }) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='venue_identities'").get())
    throw new Error('The archive has no registered venue origin.');
  const origin = db
    .prepare('SELECT is_local,fingerprint FROM venue_identities WHERE node=? AND epoch=?')
    .get(nodeId, epoch);
  if (!origin || !/^[0-9a-f]{64}$/.test(origin.fingerprint))
    throw new Error('The specified origin is missing or has no valid fingerprint.');
  if (Boolean(origin.is_local) !== sender)
    throw new Error('Provide the sender archive first and the independent receiver archive second.');
  const local = db.prepare('SELECT node AS nodeId,epoch FROM venue_identities WHERE active=1 AND is_local=1').get();
  if (!local) throw new Error('Missing archive holder identity.');
  const sourceStreamId = streamId(workspaceId, meetId, nodeId);
  const hash = createHash('sha256').update(digest({ workspaceId, meetId, sourceStreamId, nodeId, epoch }));
  let contiguous = 0n,
    highest = 0n,
    compared = 0n;
  const limit = through === undefined ? null : BigInt(through);
  const markers = db.prepare(
    'SELECT CAST(seq AS TEXT) AS n,case_id,revision,record,digest FROM venue_events WHERE sender=? AND epoch=? ORDER BY seq',
  );
  for (const row of markers.iterate(nodeId, epoch)) {
    highest = BigInt(row.n);
    const record = validateRecord('VenueCaseMarker', JSON.parse(row.record));
    if (record.caseId !== row.case_id || record.caseRevision !== row.revision || row.digest !== digest(record))
      throw new Error('The retained case marker differs from its recorded digest or identity.');
    if (highest !== contiguous + 1n) continue;
    contiguous = highest;
    if (limit === null || contiguous <= limit) {
      hash.update(row.n + ' ' + row.digest + '\n');
      compared = contiguous;
    }
  }
  return {
    identity: { ...local },
    sourceStreamId,
    keyFingerprint: origin.fingerprint,
    contiguousThrough: String(contiguous),
    highestStored: String(highest),
    comparedThrough: String(compared),
    prefixSha256: hash.digest('hex'),
  };
}
