// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Issued publications of this ledger as readers see them: the head of a publication's series, and the sealed
// content, document and status served to enrolled readers. A publication certified in a registered Director
// database answers its status from there.
import { createHash } from 'node:crypto';

import { openLedgerReader } from '../../ledger/ledger-format.mjs';
import { validateRecord } from '../../wire.mjs';

import { readDirectorPublicationStatus } from './director-publication-source.mjs';
import { candidateChunks } from './result-renderers.mjs';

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

/** `state` belongs to the series head. `currentStatus` belongs to the requested edition. */
export function readNativePublicationHead(db, workspaceId, id) {
  const row = db
    .prepare(
      `SELECT f.job, e.head, e.state,CAST(e.revision AS TEXT) AS revision
      FROM final_certifications f JOIN result_publication_series s ON s.workspace=f.workspace AND s.scope=f.scope
      JOIN result_publication_outbox e ON e.workspace=s.workspace AND e.scope=s.scope AND e.revision=s.publication_revision
      WHERE f.workspace=? AND f.id=?`,
    )
    .get(workspaceId, id);
  if (!row) return undefined;
  return { ...row, currentStatus: row.head === id ? row.state : 'SUPERSEDED' };
}

// Serve sealed publications from a separate query-only connection. Reader requests never enter the command transaction.
export class NativePublicationReader {
  constructor(config) {
    this.config = config;
    this.db = openLedgerReader(config.database);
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
          currentStatus: row.currentStatus,
        },
        conditional,
      );
    const { record } = /** @type {{ record: string }} */ (
      this.db.prepare('SELECT record FROM result_candidates WHERE job=?').get(row.job)
    );
    const candidate = JSON.parse(record);
    if (kind === 'content') return candidate;
    return { size: Number(candidate.artifacts[0].sizeBytes), chunks: candidateChunks(this.db, row.job) };
  }

  /**
   * The status response of a publication of this ledger, or else of the registered Director source; null when
   * neither has it.
   */
  status(id, meetId, conditional) {
    const native = this.read(id, 'status', conditional);
    const source = this.config.directorPublicationSource;
    if (native || !source) return native;
    const row = readDirectorPublicationStatus(source, meetId, id);
    return statusResponse(source.fileIdentity, meetId, id, row, conditional);
  }

  close() {
    this.db.close();
  }
}
