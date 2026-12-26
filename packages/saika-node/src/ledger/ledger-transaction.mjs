// SPDX-License-Identifier: Apache-2.0
// @ts-check

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */

/**
 * Runs `operation` inside the open transaction, or in a new write transaction (`BEGIN IMMEDIATE`) that commits
 * when it returns. A failure rolls the new transaction back, except an `ApiError` created with `commitState`, whose
 * changes record the rejection and are committed before the error is rethrown.
 * @template T
 * @param {DatabaseSync} db
 * @param {() => T} operation
 * @returns {T}
 */
export function writeTransaction(db, operation) {
  if (db.isTransaction) return operation();
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = operation();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    if (db.isTransaction) db.exec(error?.commitState === true ? 'COMMIT' : 'ROLLBACK');
    throw error;
  }
}

/**
 * Runs `operation` inside the open transaction, or in a new deferred transaction (`BEGIN`) so all its reads see
 * one snapshot of the ledger.
 * @template T
 * @param {DatabaseSync} db
 * @param {() => T} operation
 * @returns {T}
 */
export function readSnapshot(db, operation) {
  if (db.isTransaction) return operation();
  db.exec('BEGIN');
  try {
    const value = operation();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * Whether the ledger has the table. Tables of optional sections exist only once configured, and archived ledgers
 * predate later tables.
 * @param {DatabaseSync} db
 * @param {string} name
 */
export function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name));
}
