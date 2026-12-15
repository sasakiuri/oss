// SPDX-License-Identifier: MIT
// @ts-check
import { validateRecord } from '../../wire.mjs';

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
