// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { localLedgerPath } from './ledger-location.mjs';
import { ApiError, validateRecord } from './wire.mjs';

function fileIdentity(database) {
  const stat = statSync(database, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.ino === 0n)
    throw new Error('Expected one local Director database file.');
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function inspectSource(source, read) {
  const check = () => {
    if (fileIdentity(source.database) !== source.fileIdentity)
      throw new Error('The registered Director database was replaced.');
  };
  check();
  const db = new DatabaseSync(source.database, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
    const result = read(db);
    check();
    return result;
  } finally {
    db.close();
  }
}

const readEdition = `SELECT publication_id AS publicationId, current_status AS currentStatus,
  status_revision AS statusRevision, head_publication_id AS headPublicationId
  FROM results_book_reader_status WHERE championship_id=? AND publication_id=?`;

export function registerPublicationSource(path, meetId) {
  validateRecord('Id', meetId);
  const database = localLedgerPath(path);
  const source = { database, meetId, fileIdentity: fileIdentity(database) };
  inspectSource(source, (db) => {
    db.prepare(readEdition);
    if (!db.prepare('SELECT 1 FROM championships WHERE id=?').get(meetId))
      throw new Error('Championship not found in the selected Director database.');
  });
  return source;
}

export function publicationStatusResponse(source, meetId, publicationId, conditional) {
  let row;
  try {
    row = inspectSource(source, (db) => db.prepare(readEdition).get(meetId, publicationId));
  } catch {
    throw new ApiError(503, 'PUBLICATION_SOURCE_UNAVAILABLE');
  }
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  const value = validateRecord('PublicationStatus', { ...row, confirmedAt: new Date().toISOString() });
  // confirmedAt is a fresh observation time. The weak validator covers the complete publication state.
  const hash = createHash('sha256')
    .update(JSON.stringify([source.fileIdentity, meetId, publicationId, value.currentStatus, value.headPublicationId]))
    .digest('hex');
  const opaque = '"' + hash + '-r' + value.statusRevision + '"';
  const etag = 'W/' + opaque;
  const header = conditional?.trim() ?? '';
  const list = /^(?:W\/)?"[^"]*"(?:[ \t]*,[ \t]*(?:W\/)?"[^"]*")*$/.test(header);
  const notModified =
    header === '*' || (list && [...header.matchAll(/(?:W\/)?("[^"]*")/g)].some((match) => match[1] === opaque));
  return { value, etag, notModified };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { database: { type: 'string' }, meet: { type: 'string' } } });
    if (!values.database || !values.meet) throw new Error('Use --database DIRECTOR_DATABASE --meet CHAMPIONSHIP_UUID.');
    console.log(
      JSON.stringify({ directorPublicationSource: registerPublicationSource(values.database, values.meet) }, null, 2),
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
