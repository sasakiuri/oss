// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { localLedgerPath } from './ledger-location.mjs';
import { candidateChunks } from './result-candidates.mjs';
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

/** Public metadata of one certified, post-event Director booklet, read in one SQLite snapshot. */
export function readBookStatusEdition(source, publicationId) {
  const row = inspectSource(source, (db) =>
    db
      .prepare(
        `SELECT r.publication_id AS publicationId, r.current_status AS currentStatus,
      r.status_revision AS statusRevision, r.head_publication_id AS headPublicationId,
      CAST(b.version_number AS TEXT) AS edition
      FROM results_book_reader_status r JOIN results_book_versions b ON b.id=r.publication_id AND b.championship_id=r.championship_id
      WHERE r.championship_id=? AND r.publication_id=?`,
      )
      .get(source.meetId, publicationId),
  );
  if (!row) throw new Error('The selected booklet has no certified publication status.');
  const { edition, ...status } = row;
  validateRecord('Counter', edition);
  validateRecord('PublicationStatus', { ...status, confirmedAt: new Date().toISOString() });
  if (!['CURRENT', 'WITHDRAWN', 'SUPERSEDED'].includes(status.currentStatus))
    throw new Error('Unexpected booklet publication state.');
  return {
    edition,
    currentStatus: status.currentStatus,
    statusRevision: status.statusRevision,
    headPublicationId: status.headPublicationId,
  };
}

export function publicationStatusResponse(source, meetId, publicationId, conditional) {
  let row;
  try {
    row = inspectSource(source, (db) => db.prepare(readEdition).get(meetId, publicationId));
  } catch {
    throw new ApiError(503, 'PUBLICATION_SOURCE_UNAVAILABLE');
  }
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  return statusResponse(source.fileIdentity, meetId, publicationId, row, conditional);
}

function statusResponse(identity, meetId, publicationId, row, conditional) {
  const value = validateRecord('PublicationStatus', { ...row, confirmedAt: new Date().toISOString() });
  // confirmedAt is a fresh observation time. The weak validator covers the complete publication state.
  const hash = createHash('sha256')
    .update(JSON.stringify([identity, meetId, publicationId, value.currentStatus, value.headPublicationId]))
    .digest('hex');
  const opaque = '"' + hash + '-r' + value.statusRevision + '"';
  const etag = 'W/' + opaque;
  const header = conditional?.trim() ?? '';
  const list = /^(?:W\/)?"[^"]*"(?:[ \t]*,[ \t]*(?:W\/)?"[^"]*")*$/.test(header);
  const notModified =
    header === '*' || (list && [...header.matchAll(/(?:W\/)?("[^"]*")/g)].some((match) => match[1] === opaque));
  return { value, etag, notModified };
}

export function readNativePublicationHead(db, workspaceId, id) {
  return db
    .prepare(
      `SELECT f.job, e.head, e.state,CAST(e.revision AS TEXT) AS revision
      FROM final_certifications f JOIN result_publication_series s ON s.workspace=f.workspace AND s.scope=f.scope
      JOIN result_publication_outbox e ON e.workspace=s.workspace AND e.scope=s.scope AND e.revision=s.publication_revision
      WHERE f.workspace=? AND f.id=?`,
    )
    .get(workspaceId, id);
}

// Serve sealed publications from a separate query-only connection. Reader requests never enter the command transaction.
export class NativePublicationReader {
  constructor(config) {
    this.config = config;
    this.db = new DatabaseSync(config.database, { readOnly: true });
    this.db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
  }

  read(id, kind, conditional) {
    const { workspaceId, meetId } = this.config;
    const row = readNativePublicationHead(this.db, workspaceId, id);
    if (!row) return null;
    if (kind === 'status')
      return statusResponse(
        workspaceId,
        meetId,
        id,
        {
          publicationId: id,
          statusRevision: row.revision,
          headPublicationId: row.head,
          currentStatus: row.head === id ? row.state : 'SUPERSEDED',
        },
        conditional,
      );
    const candidate = JSON.parse(
      this.db.prepare('SELECT record FROM result_candidates WHERE job=?').get(row.job).record,
    );
    if (kind === 'content') return candidate;
    return { size: Number(candidate.artifacts[0].sizeBytes), chunks: candidateChunks(this.db, row.job) };
  }

  close() {
    this.db.close();
  }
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
