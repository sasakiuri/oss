// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration094PublicationCommandReceipts: Migration = {
  version: 94,
  name: 'publication_command_receipts',
  up(db) {
    db.exec(`
      CREATE UNIQUE INDEX uq_publication_command_key
        ON result_publication_entries(json_extract(payload_json, '$.command.key'))
        WHERE json_extract(payload_json, '$.command.key') IS NOT NULL;
    `);
  },
};
