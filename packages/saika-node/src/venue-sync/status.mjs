// SPDX-License-Identifier: MIT
import { localLedgerPath } from '../ledger-location.mjs';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkLedgerFile, inspectLedger } from '../ledger-format.mjs';
import { validateRecord } from '../wire.mjs';

export function venueStatus(filename, { peer, after = '0', limit = '50' } = {}) {
  const config = JSON.parse(readFileSync(filename, 'utf8'));
  const database = localLedgerPath(resolve(dirname(resolve(filename)), config.database));
  if (peer !== undefined) validateRecord('Id', peer);
  validateRecord('Counter', after);
  if (!/^[1-9][0-9]{0,2}$/.test(limit) || Number(limit) > 200) throw new Error('Specify a limit of 1 to 200');
  checkLedgerFile({ ...config, database, mode: 'RECOVERY' });
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    const { workspaceId, meetId } = inspectLedger(db);
    if (config.workspaceId !== workspaceId || config.meetId !== meetId) throw new Error('Ledger identity mismatch');
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='venue_identities'").get())
      return { workspaceId, meetId, streams: [], receipts: [], holds: [], records: [] };
    const streams = db
      .prepare(
        `WITH markers AS (
          SELECT sender,epoch,seq,ROW_NUMBER() OVER (PARTITION BY sender,epoch ORDER BY seq) AS position
          FROM venue_events
        ), ranges AS (
          SELECT sender,epoch,MAX(CASE WHEN seq=position THEN seq END) AS contiguous,MAX(seq) AS highest
          FROM markers GROUP BY sender,epoch
        )
        SELECT i.node,i.epoch,i.active,i.is_local AS isLocal,
          CAST(COALESCE(r.contiguous,0) AS TEXT) AS persistedThrough,
          CAST(COALESCE(r.highest,0) AS TEXT) AS highestStoredSeq
        FROM venue_identities i LEFT JOIN ranges r ON r.sender=i.node AND r.epoch=i.epoch
        ORDER BY i.node,i.epoch`,
      )
      .all();
    const receipts = db
      .prepare(
        'SELECT sender,source_epoch AS senderEpoch,receiver,receiver_epoch AS receiverEpoch,CAST(through_seq AS TEXT) AS persistedThrough FROM venue_receipts ORDER BY sender,receiver',
      )
      .all();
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
          .map(({ n, record }) => ({ seq: n, ...JSON.parse(record) }))
      : [];
    return { workspaceId, meetId, streams, receipts, holds, records };
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      config: { type: 'string' },
      peer: { type: 'string' },
      after: { type: 'string' },
      limit: { type: 'string' },
    },
  });
  if (!values.config) throw new Error('Specify --config /path/to/node.json');
  console.log(JSON.stringify(venueStatus(values.config, values), null, 2));
}
