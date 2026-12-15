// SPDX-License-Identifier: MIT
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { hasTable } from '../ledger/ledger-transaction.mjs';
import { filedReceipt } from '../records/cases/case-receipts.mjs';
import { validateRecord } from '../wire.mjs';

import { installVenueRanges, pendingAtPosition } from './ranges.mjs';
import { streamId, windowLimit } from './wire.mjs';

const limit = 9223372036854775807n;
const direction = (sender, receiver) => [sender.id, sender.epoch, receiver.id, receiver.epoch];

export class VenueStore {
  #insertEvent;
  #readEvent;
  #readWindow;
  #readRevision;
  #readFrontier;

  /**
   * @param {import('node:sqlite').DatabaseSync} db
   * @param {{ config: any, commitDelivery?: () => void, receiveSimulatorOriginal?: (record: any) => void }} options
   *   `commitDelivery` commits a verified delivery's write transaction; `receiveSimulatorOriginal` files each
   *   simulator original a receiving simulator exchange is delivered.
   */
  constructor(db, { config, commitDelivery = () => db.exec('COMMIT'), receiveSimulatorOriginal }) {
    this.db = db;
    this.config = config;
    this.commitDelivery = commitDelivery;
    this.receiveSimulatorOriginal = receiveSimulatorOriginal;
    const hasSimulatorJournal = hasTable(db, 'simulator_exchange_identity');
    if (!!config.simulator !== hasSimulatorJournal)
      throw new Error('The registered exchange does not match this journal.');
    db.exec(`
      CREATE TABLE IF NOT EXISTS venue_identities (
        node TEXT NOT NULL, epoch TEXT NOT NULL, is_local INTEGER NOT NULL, active INTEGER NOT NULL, fingerprint TEXT NOT NULL,
        PRIMARY KEY(node,epoch)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS venue_current_epoch ON venue_identities(node) WHERE active=1;
      CREATE TABLE IF NOT EXISTS venue_identity_conflicts (
        node TEXT NOT NULL, epoch TEXT NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY(node,epoch)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS venue_notice_heads (
        sender TEXT NOT NULL, epoch TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0),
        digest TEXT NOT NULL, record TEXT NOT NULL, signed_frame BLOB NOT NULL,
        PRIMARY KEY(sender,epoch)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS venue_events (
        sender TEXT NOT NULL, epoch TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0), case_id TEXT NOT NULL,
        revision TEXT NOT NULL, digest TEXT NOT NULL, record TEXT NOT NULL, source_frame BLOB,
        PRIMARY KEY(sender,epoch,seq), UNIQUE(sender,epoch,case_id,revision)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_venue_event_update BEFORE UPDATE ON venue_events
        BEGIN SELECT RAISE(ABORT,'Immutable venue event'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_venue_event_delete BEFORE DELETE ON venue_events
        BEGIN SELECT RAISE(ABORT,'Immutable venue event'); END;
      CREATE TABLE IF NOT EXISTS venue_receipts (
        sender TEXT NOT NULL, source_epoch TEXT NOT NULL, receiver TEXT NOT NULL, receiver_epoch TEXT NOT NULL,
        through_seq INTEGER NOT NULL, revision INTEGER NOT NULL, receipt TEXT NOT NULL, receipt_frame BLOB NOT NULL, PRIMARY KEY(sender,source_epoch,receiver,receiver_epoch)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS venue_recovery_prefixes (
        sender TEXT NOT NULL, source_epoch TEXT NOT NULL, receiver TEXT NOT NULL, receiver_epoch TEXT NOT NULL,
        through_seq INTEGER NOT NULL CHECK(through_seq>0), statement TEXT NOT NULL,
        PRIMARY KEY(sender,source_epoch,receiver,receiver_epoch)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS venue_holds (
        sender TEXT NOT NULL, source_epoch TEXT NOT NULL, receiver TEXT NOT NULL, receiver_epoch TEXT NOT NULL,
        reason TEXT NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY(sender,source_epoch,receiver,receiver_epoch)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS venue_transport_status (
        node TEXT NOT NULL, epoch TEXT NOT NULL, state TEXT NOT NULL, changed_at TEXT NOT NULL,
        destinations TEXT NOT NULL, through_at_connect INTEGER, last_shutdown TEXT, PRIMARY KEY(node,epoch)
      ) STRICT;`);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('venue_transport_status') WHERE name='last_shutdown'").get())
      db.exec('ALTER TABLE venue_transport_status ADD COLUMN last_shutdown TEXT');
    installVenueRanges(db);
    const owner = db.prepare('SELECT node FROM venue_identities WHERE is_local=1 LIMIT 1').get();
    if (owner && owner.node !== config.self.id) throw new Error('Venue node identity does not match the ledger');
    this.register(config.self, true);
    for (const peer of config.peers.values()) this.register(peer, false);
    this.sending = [...config.peers.values()].some((peer) => peer.send);
    if (this.sending && !config.simulator) this.catchUp();
  }

  observeTransport(state) {
    const { self, peers } = this.config;
    const destinations = [...peers.values()]
      .filter((peer) => peer.send)
      .map(({ id, epoch }) => ({ nodeId: id, epoch }));
    const changedAt = new Date().toISOString();
    const through = state === 'CONNECTED' ? this.highestStoredSeq(self) : null;
    let shutdown = null;
    if (state === 'STOPPED') {
      const contiguous = this.frontier(self);
      const highest = this.highestStoredSeq(self);
      shutdown = JSON.stringify({
        stoppedAt: changedAt,
        localNodeId: self.id,
        localEpoch: self.epoch,
        persistedThrough: String(contiguous),
        highestStoredSeq: String(highest),
        destinations: destinations.map(({ nodeId, epoch }) => {
          const confirmed = String(this.nextSendSequence(self, { id: nodeId, epoch }) - 1n);
          return {
            nodeId,
            epoch,
            through: confirmed,
            pending: pendingAtPosition(contiguous, highest, BigInt(confirmed)),
          };
        }),
      });
    }
    this.db
      .prepare(
        `INSERT INTO venue_transport_status(node,epoch,state,changed_at,destinations,through_at_connect,last_shutdown) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(node,epoch) DO UPDATE SET state=excluded.state,changed_at=excluded.changed_at,destinations=excluded.destinations,through_at_connect=excluded.through_at_connect,
        last_shutdown=COALESCE(excluded.last_shutdown,venue_transport_status.last_shutdown)
      WHERE state!=excluded.state OR destinations!=excluded.destinations OR excluded.last_shutdown IS NOT NULL`,
      )
      .run(self.id, self.epoch, state, changedAt, JSON.stringify(destinations), through, shutdown);
  }

  register(identity, local) {
    const previous = this.db
      .prepare('SELECT epoch,fingerprint FROM venue_identities WHERE node=? AND active=1')
      .get(identity.id);
    if (previous?.epoch === identity.epoch) {
      if (previous.fingerprint !== identity.keyFingerprint)
        throw new Error('Venue signing key changed within its store epoch');
      return;
    }
    if (previous && previous.epoch !== identity.previousEpoch)
      throw new Error('Venue epoch change requires the exact previous epoch');
    if (local && previous?.fingerprint === identity.keyFingerprint && this.identityConflict(identity.previousEpoch))
      throw new Error('A quarantined venue identity requires a new signing key');
    if (this.db.prepare('SELECT 1 FROM venue_identities WHERE node=? AND epoch=?').get(identity.id, identity.epoch))
      throw new Error('Retired venue epoch cannot be reactivated');
    this.db.prepare('UPDATE venue_identities SET active=0 WHERE node=?').run(identity.id);
    this.db
      .prepare('INSERT INTO venue_identities VALUES(?,?,?,1,?)')
      .run(identity.id, identity.epoch, local ? 1 : 0, identity.keyFingerprint);
  }

  identityConflict(epoch = this.config.self.epoch) {
    return this.db
      .prepare('SELECT 1 FROM venue_identity_conflicts WHERE node=? AND epoch=?')
      .get(this.config.self.id, epoch);
  }

  recordIdentityConflict() {
    const { id, epoch } = this.config.self;
    this.db
      .prepare('INSERT OR IGNORE INTO venue_identity_conflicts VALUES(?,?,?)')
      .run(id, epoch, new Date().toISOString());
  }

  catchUp() {
    // Original intake and its immutable amendments retain each revision. Catch changes made while exchange was disabled.
    const { workspaceId, meetId, self } = this.config;
    const rows = this.db.prepare(`SELECT * FROM (
      SELECT r.case_id AS caseId, json_extract(r.record,'$.receiptNumber') AS receiptNumber, '1' AS caseRevision,
        json_extract(r.record,'$.caseDigest') AS caseDigest FROM case_receipts r WHERE workspace=? AND meet_id=?
      UNION ALL
      SELECT e.case_id, json_extract(r.record,'$.receiptNumber'), CAST(e.revision AS TEXT), e.case_digest
      FROM case_entries e JOIN case_receipts r ON e.workspace=r.workspace AND e.case_id=r.case_id WHERE e.workspace=? AND r.meet_id=?
      UNION ALL
      SELECT c.case_id, json_extract(r.record,'$.receiptNumber'), CAST(c.revision AS TEXT), json_extract(c.record,'$.caseDigest')
      FROM procedure_case_changes c JOIN case_receipts r ON c.workspace=r.workspace AND c.case_id=r.case_id WHERE c.workspace=? AND r.meet_id=?
    ) m WHERE NOT EXISTS (SELECT 1 FROM venue_events v WHERE v.sender=? AND v.epoch=? AND v.case_id=m.caseId AND v.revision=m.caseRevision)
    ORDER BY caseId,CAST(caseRevision AS INTEGER)`);
    for (const row of rows.iterate(workspaceId, meetId, workspaceId, meetId, workspaceId, meetId, self.id, self.epoch))
      this.enqueue(row);
  }

  // A filed receipt or case entry changes the case register that venues replicate.
  replicateReceipt(caseId) {
    if (!this.sending) return;
    const row = filedReceipt(this.db, this.config.workspaceId, caseId);
    this.enqueue(JSON.parse(row.record));
  }

  replicateEntry(entryId) {
    if (!this.sending) return;
    const row = this.db
      .prepare(
        `SELECT e.case_id AS caseId,json_extract(r.record,'$.receiptNumber') AS receiptNumber,
        CAST(e.revision AS TEXT) AS caseRevision,e.case_digest AS caseDigest FROM case_entries e JOIN case_receipts r
        ON e.workspace=r.workspace AND e.case_id=r.case_id WHERE e.workspace=? AND e.entry_id=?`,
      )
      .get(this.config.workspaceId, entryId);
    this.enqueue(row);
  }

  enqueue({ caseId, receiptNumber, caseRevision, caseDigest }) {
    const self = this.config.self,
      record = validateRecord('VenueCaseMarker', {
        type: 'CASE_REGISTER',
        caseId,
        receiptNumber,
        caseRevision,
        caseDigest,
      });
    const hash = digest(record);
    const prior = this.#storedRevision(self, record);
    if (prior) {
      if (prior.digest !== hash) throw new Error('Local case revision changed its digest');
      return;
    }
    this.insert(self, this.highestStoredSeq(self) + 1n, record, hash);
    this.onEnqueue?.();
  }

  frontier(sender) {
    this.#readFrontier ??= this.db.prepare(
      'SELECT CAST(last_seq AS TEXT) AS n FROM venue_ranges WHERE sender=? AND epoch=? AND first_seq=1',
    );
    const row = this.#readFrontier.get(sender.id, sender.epoch);
    return BigInt(row?.n ?? '0');
  }
  #storedRevision(sender, { caseId, caseRevision }) {
    this.#readRevision ??= this.db.prepare(
      'SELECT digest FROM venue_events WHERE sender=? AND epoch=? AND case_id=? AND revision=?',
    );
    return this.#readRevision.get(sender.id, sender.epoch, caseId, caseRevision);
  }
  highestStoredSeq(sender) {
    return BigInt(
      this.db
        .prepare('SELECT CAST(COALESCE(MAX(seq),0) AS TEXT) AS n FROM venue_events WHERE sender=? AND epoch=?')
        .get(sender.id, sender.epoch).n,
    );
  }
  event(sender, seq) {
    this.#readEvent ??= this.db.prepare('SELECT digest,record FROM venue_events WHERE sender=? AND epoch=? AND seq=?');
    return this.#readEvent.get(sender.id, sender.epoch, seq);
  }
  eventWindow(sender, fromSeq, count) {
    this.#readWindow ??= this.db.prepare(
      'SELECT CAST(seq AS TEXT) AS sequence,digest,record FROM venue_events WHERE sender=? AND epoch=? AND seq>=? ORDER BY seq LIMIT ?',
    );
    return this.#readWindow.all(sender.id, sender.epoch, fromSeq, count);
  }
  insert(sender, seq, record, hash, sourceFrame = null) {
    if (seq > limit) throw new Error('Venue sequence exhausted');
    this.#insertEvent ??= this.db.prepare(
      'INSERT INTO venue_events VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(sender,epoch,case_id,revision) DO NOTHING',
    );
    const inserted = this.#insertEvent.run(
      sender.id,
      sender.epoch,
      seq,
      record.type === 'SIMULATOR_ORIGINAL' ? record.capture.eventId : record.caseId,
      record.type === 'SIMULATOR_ORIGINAL' ? record.capture.captureSeq : record.caseRevision,
      hash,
      JSON.stringify(record),
      sourceFrame,
    );
    if (!inserted.changes) throw new Error('CONTENT_CONFLICT');
  }
  ack(sender, receiver) {
    const row = this.db
      .prepare(
        'SELECT receipt FROM venue_receipts WHERE sender=? AND source_epoch=? AND receiver=? AND receiver_epoch=?',
      )
      .get(...direction(sender, receiver));
    return row ? JSON.parse(row.receipt) : null;
  }
  nextSendSequence(sender, receiver) {
    const ack = this.ack(sender, receiver);
    if (ack) return BigInt(ack.persistedThrough) + 1n;
    const restored = this.db
      .prepare(
        'SELECT CAST(through_seq AS TEXT) AS n FROM venue_recovery_prefixes WHERE sender=? AND source_epoch=? AND receiver=? AND receiver_epoch=?',
      )
      .get(...direction(sender, receiver));
    return BigInt(restored?.n ?? '0') + 1n;
  }

  saveAck(sender, receiver, receipt, frame) {
    this.db
      .prepare(
        `INSERT INTO venue_receipts VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(sender,source_epoch,receiver,receiver_epoch)
      DO UPDATE SET through_seq=excluded.through_seq,revision=excluded.revision,receipt=excluded.receipt,receipt_frame=excluded.receipt_frame`,
      )
      .run(
        ...direction(sender, receiver),
        BigInt(receipt.persistedThrough),
        BigInt(receipt.receiptRevision),
        JSON.stringify(receipt),
        frame,
      );
  }
  held(sender, receiver) {
    return Boolean(this.holdReason(sender, receiver));
  }
  holdReason(sender, receiver) {
    return this.db
      .prepare('SELECT reason FROM venue_holds WHERE sender=? AND source_epoch=? AND receiver=? AND receiver_epoch=?')
      .get(...direction(sender, receiver))?.reason;
  }
  hold(sender, receiver, reason) {
    this.db
      .prepare('INSERT OR IGNORE INTO venue_holds VALUES(?,?,?,?,?,?)')
      .run(...direction(sender, receiver), reason, new Date().toISOString());
  }
  checkpoint(sender, receiver, from, through) {
    if (through < from || through - from >= BigInt(windowLimit)) throw new Error('Invalid venue checkpoint window');
    const entries = this.db
      .prepare(
        'SELECT CAST(seq AS TEXT) AS seq,digest AS eventDigest FROM venue_events WHERE sender=? AND epoch=? AND seq BETWEEN ? AND ? ORDER BY venue_events.seq',
      )
      .all(sender.id, sender.epoch, from, through);
    if (BigInt(entries.length) !== through - from + 1n) throw new Error('Incomplete venue checkpoint range');
    const { workspaceId, meetId } = this.config;
    return digest({
      workspaceId,
      meetId,
      senderId: sender.id,
      senderStoreEpoch: sender.epoch,
      receiverId: receiver.id,
      receiverStoreEpoch: receiver.epoch,
      sourceStreamId: streamId(workspaceId, meetId, sender.id),
      fromSeq: String(from),
      throughSeq: String(through),
      entries,
    });
  }

  notice(sender, body, bytes) {
    const seq = BigInt(body.seq);
    if (seq > limit || digest(body.record) !== body.eventDigest) throw new Error('Invalid venue notice content');
    const prior = this.db
      .prepare('SELECT CAST(seq AS TEXT) AS seq,digest FROM venue_notice_heads WHERE sender=? AND epoch=?')
      .get(sender.id, sender.epoch);
    const stored = this.event(sender, seq);
    if (
      (prior?.seq === body.seq && prior.digest !== body.eventDigest) ||
      (stored && stored.digest !== body.eventDigest)
    ) {
      this.hold(sender, this.config.self, 'CONTENT_CONFLICT');
      throw new Error('CONTENT_CONFLICT');
    }
    if (prior && BigInt(prior.seq) >= seq) return;
    this.db
      .prepare(
        `INSERT INTO venue_notice_heads VALUES (?,?,?,?,?,?) ON CONFLICT(sender,epoch) DO UPDATE
      SET seq=excluded.seq,digest=excluded.digest,record=excluded.record,signed_frame=excluded.signed_frame`,
      )
      .run(sender.id, sender.epoch, seq, body.eventDigest, JSON.stringify(body.record), bytes);
  }

  receive(sender, session, records) {
    const self = this.config.self,
      from = BigInt(session.fromSeq),
      first = BigInt(records[0].body.seq);
    const through = first + BigInt(records.length - 1);
    if (first < from || through - from >= BigInt(windowLimit)) throw new Error('Invalid venue record range');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // The write transaction fixes the pre-existing sequence range for the whole delivery.
      const highest = this.highestStoredSeq(sender);
      const notice =
        sender.liveCaseNotices &&
        this.db
          .prepare(
            'SELECT CAST(seq AS TEXT) AS seq,digest FROM venue_notice_heads WHERE sender=? AND epoch=? AND seq BETWEEN ? AND ?',
          )
          .get(sender.id, sender.epoch, first, through);
      let contiguous = this.frontier(sender);
      for (const [offset, { body: packet, bytes }] of records.entries()) {
        const seq = first + BigInt(offset);
        if (String(seq) !== packet.seq) throw new Error('Venue delivery must be contiguous');
        if (packet.eventDigest !== digest(packet.record)) throw new Error('Invalid venue record content');
        if (notice?.seq === packet.seq && notice.digest !== packet.eventDigest) throw new Error('CONTENT_CONFLICT');
        const prior = seq <= highest ? this.event(sender, seq) : null;
        if (prior && prior.digest !== packet.eventDigest) throw new Error('CONTENT_CONFLICT');
        if (!prior) {
          if (seq !== contiguous + 1n) throw new Error('Venue delivery gap');
          if (this.config.simulator) this.receiveSimulatorOriginal(packet.record);
          this.insert(sender, seq, packet.record, packet.eventDigest, bytes);
        }
        if (seq === contiguous + 1n) contiguous = seq;
      }
      const receipt = {
        schemaVersion: '3.0',
        workspaceId: this.config.workspaceId,
        receiverId: self.id,
        receiverStoreEpoch: self.epoch,
        syncSessionId: session.syncSessionId,
        windowId: session.windowId,
        sourceStreamId: session.sourceStreamId,
        fromSeq: session.fromSeq,
        persistedThrough: String(through),
        receiptRevision: String(through),
        checkpointDigest: this.checkpoint(sender, self, from, through),
      };
      this.commitDelivery();
      return receipt;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      if (error.message === 'CONTENT_CONFLICT') this.hold(sender, self, error.message);
      throw error;
    }
  }
}
