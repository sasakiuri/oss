// SPDX-License-Identifier: MIT
import { sign, verify } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import { canonicalWireValue as canonical, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { readArchivedOrigin } from './archive-venue-origin.mjs';
import { restoreArchive } from './archive.mjs';
import { checkLedgerFile, inspectLedger, openLedger } from './ledger-format.mjs';
import { localLedgerPath } from './ledger-location.mjs';
import { readLocalRecord } from './office-client.mjs';
import { VenueStore } from './venue-sync/store.mjs';
import { readVenueConfig } from './venue-sync/wire.mjs';
import { acquireWriterLease } from './writer-lease.mjs';

const signingBytes = (value) => canonical({ domain: 'saika.venue.recovered-case-register.v1', value });

function statement(config, sender, receiver, archiveSha256, register) {
  if (!/^[0-9a-f]{64}$/.test(archiveSha256) || !receiver.previousEpoch || receiver.epoch === receiver.previousEpoch)
    throw new Error('Supply the verified receiver archive and a newly enrolled receiver epoch.');
  if (register.comparedThrough === '0') throw new Error('No contiguous received originals were verified.');
  return {
    workspaceId: config.workspaceId,
    meetId: config.meetId,
    senderId: sender.id,
    senderEpoch: sender.epoch,
    receiverId: receiver.id,
    receiverEpoch: receiver.epoch,
    previousReceiverEpoch: receiver.previousEpoch,
    archiveSha256,
    through: register.comparedThrough,
    prefixSha256: register.prefixSha256,
  };
}

function remember(store, sender, receiver, receipt) {
  const keys = [sender.id, sender.epoch, receiver.id, receiver.epoch];
  const encoded = Buffer.from(canonical(receipt)).toString('utf8');
  const before = store.db
    .prepare(
      'SELECT statement FROM venue_recovery_prefixes WHERE sender=? AND source_epoch=? AND receiver=? AND receiver_epoch=?',
    )
    .get(...keys);
  if (before && before.statement !== encoded)
    throw new Error('A different recovered prefix is already filed for this epoch.');
  if (!before)
    store.db
      .prepare('INSERT INTO venue_recovery_prefixes VALUES(?,?,?,?,?,?)')
      .run(...keys, BigInt(receipt.statement.through), encoded);
}

function checkEnrolled(db, party, local) {
  const row = db
    .prepare('SELECT fingerprint FROM venue_identities WHERE node=? AND epoch=? AND active=1 AND is_local=?')
    .get(party.id, party.epoch, Number(local));
  if (row?.fingerprint !== party.keyFingerprint) throw new Error('The ledger and the current enrollment do not match.');
}

function openRegistered(config, peer, work) {
  const lease = acquireWriterLease(config.database);
  let db;
  try {
    checkLedgerFile(config);
    let store;
    db = openLedger(config, (conn) => {
      checkEnrolled(conn, config.venueSync.self, true);
      checkEnrolled(conn, peer, false);
      store = new VenueStore(conn, config.venueSync);
    });
    db.exec('BEGIN IMMEDIATE');
    const self = config.venueSync.self;
    if (store.identityConflict() || store.held(self, peer) || store.held(peer, self))
      throw new Error('The enrolled register is on hold.');
    const output = work(store);
    db.exec('COMMIT');
    return output;
  } finally {
    try {
      db?.close();
    } finally {
      lease.close();
    }
  }
}

function importVerifiedPrefix(store, source, peer, digest) {
  const { config } = store,
    self = config.self;
  const { workspaceId, meetId } = inspectLedger(source);
  if (workspaceId !== config.workspaceId || meetId !== config.meetId)
    throw new Error('The archived register belongs to another workspace or meet.');
  const register = readArchivedOrigin(source, config, {
    nodeId: peer.id,
    epoch: peer.epoch,
    sender: false,
    publicKey: peer.publicKey,
  });
  if (register.identity.nodeId !== self.id || register.identity.epoch !== self.previousEpoch)
    throw new Error('The archive does not belong to the enrolled receiver predecessor.');
  const issued = statement(config, peer, self, digest, register);
  // Retain the identities to which the original packets were addressed. Only the new enrollment is active.
  for (const row of source
    .prepare('SELECT epoch,fingerprint FROM venue_identities WHERE node=? AND is_local=1')
    .iterate(self.id)) {
    if (row.epoch === self.epoch) throw new Error('The replacement epoch already exists in the backup.');
    store.db
      .prepare('INSERT OR IGNORE INTO venue_identities(node,epoch,is_local,active,fingerprint) VALUES(?,?,1,0,?)')
      .run(self.id, row.epoch, row.fingerprint);
    const retired = store.db
      .prepare('SELECT fingerprint FROM venue_identities WHERE node=? AND epoch=? AND is_local=1 AND active=0')
      .get(self.id, row.epoch);
    if (retired?.fingerprint !== row.fingerprint) throw new Error('The original receiver enrollment changed.');
  }
  const cutoff = BigInt(issued.through);
  const rows = source.prepare(
    'SELECT CAST(seq AS TEXT) AS seq,record,digest,source_frame FROM venue_events WHERE sender=? AND epoch=? AND seq<=? ORDER BY seq',
  );
  for (const row of rows.iterate(peer.id, peer.epoch, cutoff)) {
    const seq = BigInt(row.seq),
      prior = store.event(peer, seq);
    if (prior && prior.digest !== row.digest) throw new Error('A received original conflicts with the backup.');
    if (!prior) store.insert(peer, seq, JSON.parse(row.record), row.digest, row.source_frame);
  }
  const retained = readArchivedOrigin(store.db, config, {
    nodeId: peer.id,
    epoch: peer.epoch,
    sender: false,
    publicKey: peer.publicKey,
    through: issued.through,
  });
  if (retained.comparedThrough !== issued.through || retained.prefixSha256 !== issued.prefixSha256)
    throw new Error('The restored register differs from its verified prefix.');
  const receipt = {
    statement: issued,
    signature: sign(null, signingBytes(issued), config.privateKey).toString('base64url'),
  };
  remember(store, peer, self, receipt);
  return receipt;
}

export async function recoverReceivedPrefix(config, peer, archive, archiveSha256) {
  if (!peer.receive || !/^[0-9a-f]{64}$/.test(archiveSha256))
    throw new Error('Specify an enrolled input and its pinned archive.');
  const temp = await mkdtemp(join(dirname(config.database), '.saika-received-'));
  try {
    const held = join(temp, 'copy');
    await restoreArchive(archive, held, archiveSha256);
    const uri = pathToFileURL(join(held, 'recovery', 'ledger.sqlite3'));
    uri.search = '?immutable=1&mode=ro';
    const source = new DatabaseSync(uri.href, { readOnly: true });
    try {
      source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
      return openRegistered(config, peer, (store) => importVerifiedPrefix(store, source, peer, archiveSha256));
    } finally {
      source.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export function confirmReceivedPrefix(config, peer, receipt) {
  const s = receipt?.statement,
    self = config.venueSync.self;
  if (
    !peer.send ||
    typeof receipt?.signature !== 'string' ||
    Object.keys(receipt).length !== 2 ||
    !/^[A-Za-z0-9_-]{86}$/.test(receipt.signature) ||
    Buffer.from(receipt.signature, 'base64url').toString('base64url') !== receipt.signature ||
    !s ||
    !/^[1-9][0-9]{0,18}$/.test(s.through) ||
    !verify(null, signingBytes(s), peer.publicKey, Buffer.from(receipt.signature, 'base64url'))
  )
    throw new Error('The new receiver did not sign this recovery receipt.');
  return openRegistered(config, peer, (store) => {
    const predecessor = store.db
      .prepare('SELECT 1 FROM venue_identities WHERE node=? AND epoch=? AND is_local=0 AND active=0')
      .get(peer.id, peer.previousEpoch ?? '');
    if (!predecessor) throw new Error('The original receiver epoch has not been retired.');
    const register = readArchivedOrigin(store.db, config, {
      nodeId: self.id,
      epoch: self.epoch,
      sender: true,
      through: s.through,
      publicKey: self.publicKey,
    });
    const expected = statement(config, self, peer, s.archiveSha256, register);
    if (!isDeepStrictEqual(s, expected))
      throw new Error('The recovered prefix differs from the enrolled sender register.');
    remember(store, self, peer, receipt);
    return {
      receiverId: peer.id,
      receiverEpoch: peer.epoch,
      restoredThrough: s.through,
      nextSequence: String(store.nextSendSequence(self, peer)),
    };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: Object.fromEntries(
        ['config', 'peer', 'archive', 'sha256', 'receipt'].map((k) => [k, { type: 'string' }]),
      ),
    });
    const [action] = positionals;
    if (
      positionals.length !== 1 ||
      !values.config ||
      !values.peer ||
      !(
        (action === 'restore' && values.archive && values.sha256 && !values.receipt) ||
        (action === 'confirm' && values.receipt && !values.archive && !values.sha256)
      )
    )
      throw new Error(
        'Use restore --config FILE --peer ID --archive DIRECTORY --sha256 DIGEST or confirm --config FILE --peer ID --receipt FILE.',
      );
    const filename = resolve(values.config),
      cfg = parseWireJson(await readFile(filename));
    if (cfg.mode !== 'ACTIVE' || typeof cfg.venueSync !== 'string')
      throw new Error('Specify the enrolled records Node configuration.');
    const database = localLedgerPath(await realpath(resolve(dirname(filename), cfg.database)));
    const config = { ...cfg, database, venueSync: readVenueConfig(resolve(dirname(filename), cfg.venueSync), cfg) };
    const peer = config.venueSync.peers.get(values.peer);
    if (!peer) throw new Error('The requested records office is not enrolled.');
    const output =
      action === 'restore'
        ? await recoverReceivedPrefix(config, peer, values.archive, values.sha256)
        : confirmReceivedPrefix(config, peer, parseWireJson(await readLocalRecord(values.receipt)));
    console.log(JSON.stringify(output));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
