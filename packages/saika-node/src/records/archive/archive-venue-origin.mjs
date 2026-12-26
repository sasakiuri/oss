// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Runs on verified archive snapshots (archive.mjs compare-origin) and on a ledger opened read-only for venue
// recovery.
import { createHash } from 'node:crypto';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { decodeFrame, streamId, topic } from '../../venue-sync/wire.mjs';
import { validateRecord } from '../../wire.mjs';

import { inspectArchive } from './archive-snapshot.mjs';

/**
 * Reads the case markers of the origin `nodeId`/`epoch` retained in a ledger: the holder's identity, the origin's
 * key fingerprint, the contiguous and highest sequence numbers and each contiguous marker's hash line.
 */
function readOriginMarkers(db, { workspaceId, meetId }, { nodeId, epoch, sender, publicKey }) {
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
  const lines = [];
  let contiguous = 0n,
    highest = 0n;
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
      /** @type {any} Its receiver epoch is checked below, and decodeFrame verifies the frame. */
      const frame = parseWireJson(row.source_frame);
      if (!localEpochs.has(frame?.receiverStoreEpoch))
        throw new Error('Unregistered receiver epoch at marker ' + row.n);
      const self = { id: local.nodeId, epoch: frame.receiverStoreEpoch };
      const { kind, body } = decodeFrame({ workspaceId, meetId, self, peers }, channel, row.source_frame);
      if (
        kind !== 'record' ||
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
    lines.push(row.n + ' ' + row.digest + '\n');
  }
  return {
    identity: { ...local },
    sourceStreamId,
    keyFingerprint: origin.fingerprint,
    ...(verifyFrames && { verifiedReceivedMarkers: String(verified) }),
    contiguousThrough: String(contiguous),
    highestStored: String(highest),
    seed: digest({ workspaceId, meetId, sourceStreamId, nodeId, epoch }),
    lines,
  };
}

/**
 * Compare retained case markers. Each hash entry has fixed-length content and a delimited sequence number.
 * @param {ReturnType<typeof readOriginMarkers>} retained
 * @param {string} [through]
 */
function originRegister({ seed, lines, ...markers }, through) {
  const hash = createHash('sha256').update(seed);
  const compared = through === undefined ? lines.length : Math.min(lines.length, Number(BigInt(through)));
  for (const line of lines.slice(0, compared)) hash.update(line);
  return { ...markers, comparedThrough: String(compared), prefixSha256: hash.digest('hex') };
}

/**
 * The retained case markers of the origin `nodeId`/`epoch` with the hash of their contiguous prefix up to
 * `through` (all contiguous markers when omitted).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ workspaceId: string, meetId: string }} identity
 * @param {{ nodeId: string, epoch: string, sender: boolean, through?: string,
 *   publicKey?: import('node:crypto').KeyObject }} origin
 */
export function readArchivedOrigin(db, identity, { nodeId, epoch, sender, through, publicKey }) {
  return originRegister(readOriginMarkers(db, identity, { nodeId, epoch, sender, publicKey }), through);
}

/**
 * Compares the case markers of the origin `nodeId`/`epoch` retained in the sender's archive with those its
 * independent receiver retained, optionally checking the receiver's signed frames with the origin's `publicKey`.
 * @param {string} senderArchive
 * @param {string} receiverArchive
 * @param {{ nodeId: string, epoch: string, senderSha256?: string, receiverSha256?: string,
 *   publicKey?: import('node:crypto').KeyObject }} origin
 */
export async function compareVenueOrigin(
  senderArchive,
  receiverArchive,
  { nodeId, epoch, senderSha256: senderPin, receiverSha256: receiverPin, publicKey },
) {
  validateRecord('Id', nodeId);
  validateRecord('Id', epoch);
  async function inspect(path, pin, sender) {
    const { manifest, report } = await inspectArchive(path, pin, (db, identity) =>
      readOriginMarkers(db, identity, { nodeId, epoch, sender, publicKey }),
    );
    return { markers: report, archiveSha256: manifest.file.sha256 };
  }
  const register = ({ markers, archiveSha256 }, through) => ({ ...originRegister(markers, through), archiveSha256 });
  const senderArchived = await inspect(senderArchive, senderPin, true);
  let sender = register(senderArchived);
  const receiver = register(await inspect(receiverArchive, receiverPin, false), sender.contiguousThrough);
  if (
    sender.sourceStreamId !== receiver.sourceStreamId ||
    sender.keyFingerprint !== receiver.keyFingerprint ||
    sender.identity.nodeId === receiver.identity.nodeId
  )
    throw new Error('The archives do not identify the same origin on independent office nodes.');
  // The sender's prefix up to what the receiver holds, from the markers already read.
  if (sender.comparedThrough !== receiver.comparedThrough) sender = register(senderArchived, receiver.comparedThrough);
  const source = BigInt(sender.contiguousThrough),
    received = BigInt(receiver.contiguousThrough);
  let state = 'MATCH',
    remaining;
  const matched = sender.prefixSha256 === receiver.prefixSha256;
  if (!matched) state = 'CONFLICTING_PREFIX';
  else if (sender.contiguousThrough !== sender.highestStored || receiver.contiguousThrough !== receiver.highestStored)
    state = 'INCOMPLETE_SEQUENCE';
  else if (source !== received) {
    state = source < received ? 'RECEIVER_HAS_LATER_MARKERS' : 'SENDER_HAS_LATER_MARKERS';
    remaining = {
      first: String((source < received ? source : received) + 1n),
      last: String(source < received ? received : source),
    };
  }
  return {
    state,
    originNodeId: nodeId,
    originEpoch: epoch,
    sourceStreamId: sender.sourceStreamId,
    commonThrough: matched ? receiver.comparedThrough : null,
    remaining,
    sender,
    receiver,
  };
}
