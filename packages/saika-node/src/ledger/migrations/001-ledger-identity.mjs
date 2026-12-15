// SPDX-License-Identifier: MIT
// @ts-check
// Version 1: the installation identity and the command results, as the first ledgers were created. The stores
// created their own tables when they opened, until version 2 declared them.

function up(db) {
  db.exec(`
        CREATE TABLE installation (
          singleton INTEGER PRIMARY KEY CHECK(singleton = 1), workspace TEXT NOT NULL, meet TEXT NOT NULL
        ) STRICT;
        CREATE TABLE commands (
          id TEXT PRIMARY KEY, principal TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL
        ) STRICT;`);
}

export const ledgerIdentity = { version: 1, name: 'ledger identity', up };
