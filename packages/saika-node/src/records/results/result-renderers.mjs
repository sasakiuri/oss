// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The result renderers and how to read what they produced: the renderer of a reserved candidate and its identity,
// the stored document of a rendered job, and the printed edition and qualification table of a sealed document.
// The renderer modules are self-hashed and frozen (README, "Self-hashed source files"), so their output layout is
// described here, not imported from them.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { preliminaryStandings } from '../../preliminary-standings.mjs';
import { qualificationStandings } from '../../qualification-standings.mjs';
import { venueBulletin } from '../../venue-bulletin.mjs';
import { validateRecord } from '../../wire.mjs';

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

/**
 * Recognizes the header line of a printed result document: its form and the publication, edition, candidate and
 * scope it names.
 * @param {string | void} header The first line, if any.
 */
export function printedEdition(header) {
  const line = header || '';
  const title = line.match(/^<!doctype html><html lang="ja"><meta charset="utf-8"><title>([^<]+)<\/title>/)?.[1];
  const bulletin = title === '会場提出成績（参考）';
  if (!bulletin && !['個人予選速報', '個人予選順位表', '個人予選順位表（最終結果候補）'].includes(title))
    throw new Error('Unrecognized Saika result copy.');
  const match = line.match(
    /<p>公表予定 ID ([^ <]+) ／ 予定版 ([0-9]+)(?: ／ |<\/p><p>)候補 ID ([^ <]+) ／ 対象 ([^ <]+)<\/p>/,
  );
  if (!match) throw new Error('Missing publication identity or edition in result copy.');
  return {
    form: bulletin ? 'VENUE_REPORTED_INFORMATION' : 'ADJUDICATED_INDIVIDUAL_QUALIFICATION',
    publicationId: validateRecord('Id', match[1]),
    edition: validateRecord('Counter', match[2]),
    candidateId: validateRecord('Id', match[3]),
    scopeId: validateRecord('Id', match[4]),
  };
}

// The table header the qualification renderer writes (qualification-standings.mjs).
const columns = [
  '順位',
  'エントリー ID',
  '合計',
  'インナーテン',
  'シリーズ順の得点（0.1 点単位）',
  '会場提出 ID',
  '成績版 ID',
  '原資料の SHA-256',
];
const tableStart =
  '<table><thead><tr>' + columns.map((title) => '<th>' + title + '</th>').join('') + '</tr></thead><tbody>';
const tableEnd = '</tbody></table></html>';

export function* reportLines(parts, maxLineLength = Infinity) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  for (const part of parts) {
    if (part === null) continue;
    const text = typeof part === 'string' ? part : decoder.decode(part, { stream: true });
    const segments = (pending + text).split('\n');
    if (segments.some((line) => line.length > maxLineLength)) throw new Error('Unrecognized result document layout.');
    pending = segments.pop();
    yield* segments;
  }
  pending += decoder.decode();
  if (pending) yield pending;
}

// In this report format the published ranks exist only in the sealed HTML. Read its fixed
// table as data. A different layout requires its own reader before any ranks can be compared.
export function readQualificationRows(lines) {
  const entries = new Map();
  let state = 'HEADER';
  for (const line of lines) {
    if (state === 'HEADER') {
      if (line === tableStart) state = 'ROWS';
      continue;
    }
    if (state === 'ROWS' && line === tableEnd) {
      state = 'END';
      continue;
    }
    if (state !== 'ROWS' || !line.startsWith('<tr><td>') || !line.endsWith('</td></tr>'))
      throw new Error('Unsupported archived qualification table');
    const cells = line.slice('<tr><td>'.length, -'</td></tr>'.length).split('</td><td>');
    if (cells.length !== columns.length) throw new Error('Unsupported archived qualification row');
    const [place, entry, reportedTotal, , , submission, version, source] = cells;
    const rank = place === '—' ? null : Number(place);
    if (rank !== null && (!Number.isSafeInteger(rank) || rank < 1 || String(rank) !== place))
      throw new Error('Invalid archived qualification rank');
    const row = {
      entryId: validateRecord('Id', entry),
      submissionId: validateRecord('Id', submission),
      resultRevisionId: validateRecord('Id', version),
      sourceDigest: validateRecord('Digest', source),
      rank,
      reportedTotal,
    };
    const key = row.submissionId + '/' + row.entryId;
    if (entries.has(key)) throw new Error('Duplicate entry in qualification table');
    entries.set(key, row);
  }
  if (state !== 'END') throw new Error('Missing or unsupported archived qualification table');
  return entries;
}
