// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { decodeFrame, streamId, topic } from '../../venue-sync/wire.mjs';
import { validateRecord } from '../../wire.mjs';

// Compare retained case markers. Each hash entry has fixed-length content and a delimited sequence number.
export function readArchivedOrigin(db, { workspaceId, meetId }, { nodeId, epoch, sender, through, publicKey }) {
  if (!hasTable(db, 'venue_identities')) throw new Error('The archive has no registered venue origin.');
  const origin = db
    .prepare('SELECT is_local,fingerprint FROM venue_identities WHERE node=? AND epoch=?')
    .get(nodeId, epoch);
  if (!origin || !/^[0-9a-f]{64}$/.test(origin.fingerprint))
    throw new Error('The specified origin is missing or has no valid fingerprint.');
  if (
    publicKey &&
    (publicKey.type !== 'public' ||
      publicKey.asymmetricKeyType !== 'ed25519' ||
      createHash('sha256')
        .update(publicKey.export({ type: 'spki', format: 'der' }))
        .digest('hex') !== origin.fingerprint)
  )
    throw new Error('The supplied signing key differs from the registered origin.');
  if (Boolean(origin.is_local) !== sender)
    throw new Error('Provide the sender archive first and the independent receiver archive second.');
  const local = db.prepare('SELECT node AS nodeId,epoch FROM venue_identities WHERE active=1 AND is_local=1').get();
  if (!local) throw new Error('Missing archive holder identity.');
  const sourceStreamId = streamId(workspaceId, meetId, nodeId);
  const verifyFrames = !!publicKey && !sender;
  const peers = new Map([[nodeId, { id: nodeId, epoch, publicKey }]]);
  const localEpochs = verifyFrames
    ? new Set(
        db
          .prepare('SELECT epoch FROM venue_identities WHERE node=? AND is_local=1')
          .all(local.nodeId)
          .map((r) => r.epoch),
      )
    : null;
  const channel = topic(workspaceId, nodeId, local.nodeId, 'record');
  let verified = 0n;
  const hash = createHash('sha256').update(digest({ workspaceId, meetId, sourceStreamId, nodeId, epoch }));
  let contiguous = 0n,
    highest = 0n,
    compared = 0n;
  const limit = through === undefined ? null : BigInt(through);
  const markers = db.prepare(
    `SELECT CAST(seq AS TEXT) AS n,case_id,revision,record,digest${verifyFrames ? ',source_frame' : ''} FROM venue_events WHERE sender=? AND epoch=? ORDER BY seq`,
  );
  for (const row of markers.iterate(nodeId, epoch)) {
    highest = BigInt(row.n);
    const record = validateRecord('VenueCaseMarker', JSON.parse(row.record));
    if (record.caseId !== row.case_id || record.caseRevision !== row.revision || row.digest !== digest(record))
      throw new Error('The retained case marker differs from its recorded digest or identity.');
    if (verifyFrames) {
      if (!row.source_frame) throw new Error('Missing signed source frame at marker ' + row.n);
      const frame = parseWireJson(row.source_frame);
      if (!localEpochs.has(frame?.receiverStoreEpoch))
        throw new Error('Unregistered receiver epoch at marker ' + row.n);
      const self = { id: local.nodeId, epoch: frame.receiverStoreEpoch };
      const { body } = decodeFrame({ workspaceId, meetId, self, peers }, channel, row.source_frame);
      if (
        body.sourceStreamId !== sourceStreamId ||
        body.seq !== row.n ||
        body.eventDigest !== row.digest ||
        digest(body.record) !== row.digest
      )
        throw new Error('The signed packet differs from archived marker ' + row.n);
      verified++;
    }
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
    ...(verifyFrames && { verifiedReceivedMarkers: String(verified) }),
    contiguousThrough: String(contiguous),
    highestStored: String(highest),
    comparedThrough: String(compared),
    prefixSha256: hash.digest('hex'),
  };
}
