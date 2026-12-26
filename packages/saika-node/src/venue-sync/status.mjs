// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { runCli } from '../app/cli.mjs';
import { checkLedgerFile, inspectLedger, openLedgerReader } from '../ledger/ledger-format.mjs';
import { localLedgerPath } from '../ledger/ledger-location.mjs';
import { hasTable } from '../ledger/ledger-transaction.mjs';
import { validateRecord } from '../wire.mjs';

import { pendingAtPosition, readVenueStreams } from './ranges.mjs';

function registerDeliveryStatus(db, streams, confirmations) {
  if (!hasTable(db, 'venue_transport_status')) return {};
  const local = streams.find((s) => s.active && s.isLocal);
  if (!local) return {};
  const record = db
    .prepare(
      'SELECT state,changed_at,destinations,CAST(through_at_connect AS TEXT) AS cut FROM venue_transport_status WHERE node=? AND epoch=?',
    )
    .get(local.node, local.epoch);
  if (!record) return {};
  const contiguous = BigInt(local.persistedThrough);
  const highest = BigInt(local.highestStoredSeq);
  const deliveryBacklog = JSON.parse(record.destinations).map(({ nodeId, epoch }) => {
    const ack = confirmations.find(
      (r) =>
        r.sender === local.node && r.senderEpoch === local.epoch && r.receiver === nodeId && r.receiverEpoch === epoch,
    );
    const through = ack?.persistedThrough ?? '0';
    return { nodeId, epoch, through, pending: pendingAtPosition(contiguous, highest, BigInt(through)) };
  });
  const recovering = record.state === 'CONNECTED';
  if (!recovering && record.state !== 'DISCONNECTED') return { deliveryBacklog };
  const cutoff = BigInt(record.cut ?? local.highestStoredSeq);
  const destinations = recovering
    ? deliveryBacklog.map((d) => ({ ...d, pending: pendingAtPosition(contiguous, highest, BigInt(d.through), cutoff) }))
    : deliveryBacklog;
  const waiting = destinations.some((d) => d.pending !== '0');
  if (recovering && !waiting) return { deliveryBacklog };
  const connectionIncident = {
    state: recovering ? 'RECOVERING' : 'DISCONNECTED',
    lastChangedAt: record.changed_at,
    localNodeId: local.node,
    localEpoch: local.epoch,
    priority: !recovering && waiting ? 'ACTION_REQUIRED' : 'MONITOR',
    responsible: 'Venue records administrator',
    nextAction: recovering
      ? 'Confirm each destination receipt against the reconnect position.'
      : 'Check the enrolled broker connection and confirm each destination receipt after reconnecting.',
    destinations,
  };
  return { deliveryBacklog, connectionIncident };
}

/**
 * @typedef {object} VenueStatus The case register of a venue Node's ledger.
 * @property {string} workspaceId
 * @property {string} meetId
 * @property {object[]} streams
 * @property {object[]} receipts
 * @property {object[]} [recoveredPrefixes]
 * @property {object[]} holds
 * @property {object[]} records The records of `peer` after `after`, at most `limit`.
 * @property {any[]} [identityConflicts]
 * @property {any[]} [liveNotices]
 * @property {any[]} [deliveryBacklog]
 * @property {any} [connectionIncident]
 * @property {any} [lastShutdown]
 */

/**
 * @param {string} filename The Node configuration.
 * @param {{ peer?: string, after?: string, limit?: string }} [options]
 * @returns {VenueStatus}
 */
export function venueStatus(filename, { peer, after = '0', limit = '50' } = {}) {
  const config = JSON.parse(readFileSync(filename, 'utf8'));
  const database = localLedgerPath(resolve(dirname(resolve(filename)), config.database));
  if (peer !== undefined) validateRecord('Id', peer);
  validateRecord('Counter', after);
  if (!/^[1-9][0-9]{0,2}$/.test(limit) || Number(limit) > 200) throw new Error('Specify a limit of 1 to 200');
  checkLedgerFile({ ...config, database, mode: 'RECOVERY' });
  const db = openLedgerReader(database);
  try {
    db.exec('BEGIN');
    const { workspaceId, meetId } = inspectLedger(db);
    if (config.workspaceId !== workspaceId || config.meetId !== meetId) throw new Error('Ledger identity mismatch');
    if (!hasTable(db, 'venue_identities'))
      return { workspaceId, meetId, streams: [], receipts: [], holds: [], records: [] };
    const streams = readVenueStreams(db);
    const receipts = db
      .prepare(
        'SELECT sender,source_epoch AS senderEpoch,receiver,receiver_epoch AS receiverEpoch,CAST(through_seq AS TEXT) AS persistedThrough FROM venue_receipts ORDER BY sender,receiver',
      )
      .all();
    const recoveredPrefixes = hasTable(db, 'venue_recovery_prefixes')
      ? db
          .prepare(
            'SELECT sender,source_epoch AS senderEpoch,receiver,receiver_epoch AS receiverEpoch,CAST(through_seq AS TEXT) AS persistedThrough FROM venue_recovery_prefixes ORDER BY sender,receiver',
          )
          .all()
      : [];
    const holds = db
      .prepare(
        'SELECT sender, source_epoch AS senderEpoch, receiver, receiver_epoch AS receiverEpoch, reason, recorded_at AS recordedAt FROM venue_holds ORDER BY recorded_at',
      )
      .all();
    const records = peer
      ? db
          .prepare(
            `SELECT CAST(seq AS TEXT) AS n,record FROM venue_events e JOIN venue_identities i
      ON e.sender=i.node AND e.epoch=i.epoch WHERE i.active=1 AND i.is_local=0 AND e.sender=? AND e.seq>? ORDER BY e.seq LIMIT ?`,
          )
          .all(peer, BigInt(after), Number(limit))
          .map(({ n, record }) => ({ seq: n, ...JSON.parse(/** @type {string} */ (record)) }))
      : [];
    const identityConflicts = hasTable(db, 'venue_identity_conflicts')
      ? db
          .prepare(
            `SELECT c.node AS nodeId,c.epoch,c.recorded_at AS recordedAt,i.active
        FROM venue_identity_conflicts c JOIN venue_identities i USING(node,epoch) ORDER BY c.recorded_at,c.node,c.epoch`,
          )
          .all()
      : [];
    const notices = hasTable(db, 'venue_notice_heads')
      ? db
          .prepare(
            `SELECT h.sender AS node,h.epoch,CAST(h.seq AS TEXT) AS seq,h.digest,h.record
          FROM venue_notice_heads h JOIN venue_identities i ON h.sender=i.node AND h.epoch=i.epoch
          WHERE i.active=1 ORDER BY h.sender,h.epoch`,
          )
          .all()
          .map(({ record, ...head }) => ({ ...head, record: JSON.parse(/** @type {string} */ (record)) }))
      : [];
    const delivery = identityConflicts.some((c) => c.active)
      ? {}
      : registerDeliveryStatus(db, streams, [...receipts, ...recoveredPrefixes]);
    const hasShutdown = db
      .prepare("SELECT 1 FROM pragma_table_info('venue_transport_status') WHERE name='last_shutdown'")
      .get();
    const shutdown =
      hasShutdown &&
      db
        .prepare(
          `SELECT t.last_shutdown FROM venue_transport_status t
      JOIN venue_identities i USING(node,epoch) WHERE i.active=1 AND i.is_local=1`,
        )
        .get()?.last_shutdown;
    return {
      workspaceId,
      meetId,
      streams,
      receipts,
      ...(recoveredPrefixes.length && { recoveredPrefixes }),
      holds,
      records,
      ...(identityConflicts.length && { identityConflicts }),
      ...(notices.length && { liveNotices: notices }),
      ...delivery,
      ...(shutdown && { lastShutdown: JSON.parse(/** @type {string} */ (shutdown)) }),
    };
  } finally {
    db.close();
  }
}

runCli(import.meta.main, async () => {
  const { values } = parseArgs({
    options: {
      config: { type: 'string' },
      peer: { type: 'string' },
      after: { type: 'string' },
      limit: { type: 'string' },
      summary: { type: 'boolean' },
    },
  });
  if (!values.config) throw new Error('Specify --config /path/to/node.json');
  const result = venueStatus(values.config, values);
  if (values.summary) {
    const incident = result.connectionIncident;
    console.log('Case register · meet ' + result.meetId);
    for (const notice of result.liveNotices ?? [])
      console.log(`Latest filing notice · ${notice.node} · sequence ${notice.seq} · case ${notice.record.caseId}`);
    const conflict = result.identityConflicts?.find((c) => c.active);
    if (conflict) {
      console.log('ACTION_REQUIRED · Broker reported the same client ID in use · ' + conflict.recordedAt);
      console.log('Quarantined venue ' + conflict.nodeId + ' · ' + conflict.epoch);
      console.log(
        'Venue records administrator · Isolate both copies, reconcile the original filings and re-enroll the verified writer.',
      );
    } else if (incident) {
      const state = incident.state === 'RECOVERING' ? 'Register delivery recovering' : 'Broker connection lost';
      console.log(incident.priority + ' · ' + state + ' · last observed ' + incident.lastChangedAt);
      console.log('Origin ' + incident.localNodeId + ' · ' + incident.localEpoch);
      for (const peer of incident.destinations)
        console.log(
          'Destination ' +
            peer.nodeId +
            ' · ' +
            peer.epoch +
            ' · pending ' +
            (peer.pending ?? 'unknown') +
            ' · confirmed through ' +
            peer.through,
        );
      console.log(incident.responsible + ' · ' + incident.nextAction);
    } else {
      console.log('No recorded connection incident awaiting action.');
    }
    for (const peer of result.deliveryBacklog ?? [])
      console.log(
        `Current backlog · ${peer.nodeId} · ${peer.epoch} · pending ${peer.pending ?? 'unknown'} · confirmed through ${peer.through}`,
      );
    if (result.lastShutdown) {
      const cut = result.lastShutdown;
      console.log(
        'Last recorded shutdown · ' +
          cut.stoppedAt +
          ' · stored through ' +
          cut.persistedThrough +
          ' · highest ' +
          cut.highestStoredSeq,
      );
      for (const peer of cut.destinations)
        console.log(
          'At shutdown · destination ' +
            peer.nodeId +
            ' · ' +
            peer.epoch +
            ' · confirmed through ' +
            peer.through +
            ' · pending ' +
            (peer.pending ?? 'unknown'),
        );
    }
    console.log('Register holds · ' + result.holds.length);
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
});
