// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Readers of the authority_registry table, which AuthorityRegistry writes: versioned rule manifests, policies,
// procedure bundles, appointments and delegations.

/**
 * The latest version of a registered record, parsed, or undefined.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspace
 * @param {string} meet
 * @param {string} kind
 * @param {string} id
 */
export function currentAuthorityRecord(db, workspace, meet, kind, id) {
  const row = db
    .prepare(
      'SELECT record FROM authority_registry WHERE workspace=? AND meet=? AND kind=? AND id=? ORDER BY version DESC LIMIT 1',
    )
    .get(workspace, meet, kind, id);
  return row && JSON.parse(String(row.record));
}
