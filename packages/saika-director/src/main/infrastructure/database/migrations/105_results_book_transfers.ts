// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration105ResultsBookTransfers: Migration = {
  version: 105,
  name: 'results_book_transfers',
  up(db) {
    db.exec(`
      CREATE TABLE results_book_transfers (
        id TEXT PRIMARY KEY NOT NULL,
        export_id TEXT NOT NULL REFERENCES results_book_exports(id),
        transfer_id TEXT NOT NULL,
        event TEXT NOT NULL CHECK (event IN ('DISPATCHED','RECEIVED','ADOPTED','CORRECTION_SENT')),
        record_json TEXT NOT NULL CHECK (json_valid(record_json))
      );
      CREATE INDEX idx_book_transfers_export ON results_book_transfers(export_id);
      CREATE UNIQUE INDEX idx_book_transfer_stage ON results_book_transfers(transfer_id,event) WHERE event!='CORRECTION_SENT';
      CREATE UNIQUE INDEX idx_book_transfer_correction ON results_book_transfers(transfer_id,json_extract(record_json,'$.statusRevision')) WHERE event='CORRECTION_SENT';
      CREATE TRIGGER trg_book_transfer_no_update BEFORE UPDATE ON results_book_transfers
      BEGIN SELECT RAISE(ABORT, 'Transfer evidence is append-only'); END;
      CREATE TRIGGER trg_book_transfer_no_delete BEFORE DELETE ON results_book_transfers
      BEGIN SELECT RAISE(ABORT, 'Transfer evidence is append-only'); END;
    `);
  },
};
