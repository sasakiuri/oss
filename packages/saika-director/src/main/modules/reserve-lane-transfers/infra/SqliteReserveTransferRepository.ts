// SPDX-License-Identifier: Apache-2.0
import { selectGroupedBy } from '@/main/infrastructure/database/selectGroupedBy';
import type Database from 'better-sqlite3';

import type { ReserveLaneTransferRequest } from '@sasakiuri/saika-protocol/ReserveLaneTransfer';

import type {
  IReserveTransferRepository,
  ReserveTransferEntry,
  NewTransferEntry,
} from '../domain/IReserveTransferRepository';

export class SqliteReserveTransferRepository implements IReserveTransferRepository {
  constructor(private readonly db: Database.Database) {}
  create(request: ReserveLaneTransferRequest) {
    this.db
      .prepare('INSERT INTO reserve_lane_transfers (id, competition_id, request_json) VALUES (?, ?, ?)')
      .run(request.id, request.competitionId, JSON.stringify(request));
  }
  find(id: string): ReserveLaneTransferRequest | null {
    const row = this.db.prepare('SELECT request_json FROM reserve_lane_transfers WHERE id = ?').get(id) as
      { request_json: string } | undefined;
    return row ? (JSON.parse(row.request_json) as ReserveLaneTransferRequest) : null;
  }
  list(competitionId: string): ReserveLaneTransferRequest[] {
    return this.db
      .prepare('SELECT request_json FROM reserve_lane_transfers WHERE competition_id = ? ORDER BY rowid')
      .all(competitionId)
      .map((row) => JSON.parse((row as { request_json: string }).request_json) as ReserveLaneTransferRequest);
  }
  entriesByTransfer(ids: readonly string[]) {
    return selectGroupedBy(
      this.db,
      ids,
      (keys) =>
        `SELECT transfer_id,operation,entry_json FROM reserve_lane_transfer_events WHERE transfer_id IN (${keys}) ORDER BY rowid`,
      (row: { transfer_id: string; operation: string; entry_json: string }) => row.transfer_id,
      (row): ReserveTransferEntry => {
        const entry = JSON.parse(row.entry_json) as ReserveTransferEntry & { transferId: string };
        // A damaged envelope must not hide an authorization or associate it with another transfer.
        if (row.operation === 'RESUME_AUTHORIZED' || entry?.operation === 'RESUME_AUTHORIZED') {
          if (entry?.operation !== row.operation || entry?.transferId !== row.transfer_id)
            return { operation: 'RESUME_AUTHORIZED', detail: null };
        }
        return entry;
      },
    );
  }
  entries(id: string): ReserveTransferEntry[] {
    return this.entriesByTransfer([id]).get(id) ?? [];
  }
  append(entry: NewTransferEntry) {
    this.db
      .prepare('INSERT INTO reserve_lane_transfer_events (id, transfer_id, operation, entry_json) VALUES (?, ?, ?, ?)')
      .run(entry.id, entry.transferId, entry.operation, JSON.stringify(entry));
  }
  activationRevision(): number {
    return (
      this.db
        .prepare(
          "SELECT COALESCE(MAX(rowid), 0) AS revision FROM reserve_lane_transfer_events WHERE operation = 'TARGET_ACTIVE'",
        )
        .get() as { revision: number }
    ).revision;
  }
}
