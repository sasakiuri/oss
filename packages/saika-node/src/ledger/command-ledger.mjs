// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The commands table: one recorded outcome per command ID, created with the ledger (ledger-format.mjs).

/**
 * @typedef {import('@sasakiuri/saika-protocol/v3').CommandResult} CommandResult
 * @typedef {{ status: number, result: CommandResult }} RecordedOutcome
 */

export class CommandLedger {
  #find;
  #save;

  /** @param {import('node:sqlite').DatabaseSync} db */
  constructor(db) {
    this.db = db;
  }

  /**
   * The recorded command, or undefined.
   * @param {string} commandId
   * @returns {{ principal: string, digest: string, outcome: RecordedOutcome } | undefined}
   */
  find(commandId) {
    this.#find ??= this.db.prepare('SELECT principal, digest, result FROM commands WHERE id=?');
    const row = this.#find.get(commandId);
    return (
      row && { principal: String(row.principal), digest: String(row.digest), outcome: JSON.parse(String(row.result)) }
    );
  }

  /** @param {string} commandId */
  has(commandId) {
    return Boolean(this.db.prepare('SELECT 1 FROM commands WHERE id=?').get(commandId));
  }

  /**
   * The outcome of a command the principal submitted, or undefined.
   * @param {string} commandId
   * @param {string} principalId
   * @returns {RecordedOutcome | undefined}
   */
  outcome(commandId, principalId) {
    const row = this.db.prepare('SELECT result FROM commands WHERE id=? AND principal=?').get(commandId, principalId);
    return row && JSON.parse(String(row.result));
  }

  /**
   * @param {string} commandId
   * @param {string} principalId
   * @param {string} digest The canonical digest of the command bytes.
   * @param {RecordedOutcome} outcome
   */
  record(commandId, principalId, digest, outcome) {
    this.#save ??= this.db.prepare('INSERT INTO commands (id,principal,digest,result) VALUES (?, ?, ?, ?)');
    this.#save.run(commandId, principalId, digest, JSON.stringify(outcome));
  }
}
