// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Renderer identity for reserved candidates and access to their stored chunks.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { preliminaryStandings } from '../../preliminary-standings.mjs';
import { qualificationStandings } from '../../qualification-standings.mjs';
import { venueBulletin } from '../../venue-bulletin.mjs';

export { printedEdition, readQualificationRows, reportLines } from './printed-results.mjs';

// The renderer identity is the SHA-256 of these source files. Reservations and issued editions store it,
// and rendering, certification and archive replay compare it. Any byte change to the hashed files, even
// formatting or a comment, breaks queued jobs and the replay of issued editions. Tools that rewrite or
// annotate sources must skip these files; tests/self-hashed-sources.test.mjs pins the digests.
function rendererDigest(...files) {
  const hash = createHash('sha256');
  for (const file of files) hash.update(readFileSync(new URL(file, import.meta.url)));
  return 'sha256:' + hash.digest('hex');
}
const informationRenderer = rendererDigest('../../venue-bulletin.mjs');
const qualificationRenderer = rendererDigest('../../qualification-standings.mjs');
const preliminaryRenderer = rendererDigest('../../preliminary-standings.mjs', '../../qualification-standings.mjs');

/** The renderer of a reserved cut: a live venue bulletin, or individual qualification standings (preliminary or final). */
export function rendererFor(cut) {
  if (cut.purpose === 'PRELIMINARY_RESULTS') return { digest: preliminaryRenderer, document: preliminaryStandings };
  if (cut.qualification) return { digest: qualificationRenderer, document: qualificationStandings };
  return { digest: informationRenderer, document: venueBulletin };
}

/**
 * The stored document of a rendered candidate job, chunk by chunk.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {import('node:sqlite').SQLInputValue} job
 */
export function* candidateChunks(db, job) {
  const read = db.prepare('SELECT bytes FROM candidate_artifact_chunks WHERE job=? AND ordinal=?');
  for (let i = 0; ; i++) {
    const row = read.get(job, i);
    if (!row) return;
    yield /** @type {Uint8Array} */ (row.bytes);
  }
}
