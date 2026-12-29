// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The sealed report format is fixed by the self-hashed renderer sources. Readers only need
// the printed document, including its exact column names and the published order of the rows.
import { validateRecord } from '../../wire.mjs';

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

/** @param {string} place */
function issuedRank(place) {
  if (place === '—') return null;
  const rank = Number(place);
  if (!Number.isSafeInteger(rank) || rank < 1 || String(rank) !== place)
    throw new Error('Invalid archived qualification rank');
  return rank;
}

/** @typedef {ReturnType<typeof readQualificationRow>} QualificationRow */

/** @param {string} line */
function readQualificationRow(line) {
  if (!line.startsWith('<tr><td>') || !line.endsWith('</td></tr>'))
    throw new Error('Unsupported archived qualification table');
  const cells = line.slice('<tr><td>'.length, -'</td></tr>'.length).split('</td><td>');
  if (cells.length !== columns.length) throw new Error('Unsupported archived qualification row');
  const [place, entry, reportedTotal, , , submission, version, source] = cells;
  const rank = issuedRank(place);
  return {
    entryId: validateRecord('Id', entry),
    submissionId: validateRecord('Id', submission),
    resultRevisionId: validateRecord('Id', version),
    sourceDigest: validateRecord('Digest', source),
    rank,
    reportedTotal,
  };
}

// In this report format the published ranks exist only in the sealed HTML. Read its fixed
// table as data. A different layout requires its own reader before any ranks can be compared.
/** @param {Iterable<string>} lines */
export function readQualificationRows(lines) {
  /** @type {Map<string, QualificationRow>} */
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
    if (state !== 'ROWS') throw new Error('Unsupported archived qualification table');
    const row = readQualificationRow(line);
    const key = row.submissionId + '/' + row.entryId;
    if (entries.has(key)) throw new Error('Duplicate entry in qualification table');
    entries.set(key, row);
  }
  if (state !== 'END') throw new Error('Missing or unsupported archived qualification table');
  return entries;
}
