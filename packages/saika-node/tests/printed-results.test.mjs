// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { printedEdition, readQualificationRows, reportLines } from '../src/records/results/result-renderers.mjs';

test('printed documents retain split UTF-8 characters, line boundaries and the final unterminated line', () => {
  const bytes = Buffer.from('順位\n\n二\n最終');
  const parts = [bytes.subarray(0, 2), null, bytes.subarray(2, 5), bytes.subarray(5, 9), bytes.subarray(9)];
  assert.deepEqual([...reportLines(parts, 2)], ['順位', '', '二', '最終']);
  assert.deepEqual([...reportLines(['a', 'b\n', null])], ['ab']);
  assert.throws(() => [...reportLines(['a', 'bc\n'], 2)], /Unrecognized result document layout/);
  assert.throws(() => [...reportLines([bytes.subarray(0, 2)])], TypeError);
});

test('an edition identifies the publication, candidate and scope in either printed header layout', () => {
  const publicationId = randomUUID(),
    candidateId = randomUUID(),
    scopeId = randomUUID();
  for (const [title, separator, form] of [
    ['個人予選順位表（最終結果候補）', ' ／ ', 'ADJUDICATED_INDIVIDUAL_QUALIFICATION'],
    ['会場提出成績（参考）', '</p><p>', 'VENUE_REPORTED_INFORMATION'],
  ]) {
    const head = '<!doctype html><html lang="ja"><meta charset="utf-8"><title>' + title + '</title>';
    const identity =
      '<p>公表予定 ID ' +
      publicationId +
      ' ／ 予定版 12' +
      separator +
      '候補 ID ' +
      candidateId +
      ' ／ 対象 ' +
      scopeId +
      '</p>';
    assert.deepEqual(printedEdition(head + identity), { form, publicationId, candidateId, scopeId, edition: '12' });
    assert.throws(() => printedEdition(head), /Missing publication identity or edition/);
  }
  assert.throws(() => printedEdition(''), /Unrecognized Saika result copy/);
});

const heading =
  '<table><thead><tr><th>順位</th><th>エントリー ID</th><th>合計</th><th>インナーテン</th><th>シリーズ順の得点（0.1 点単位）</th><th>会場提出 ID</th><th>成績版 ID</th><th>原資料の SHA-256</th></tr></thead><tbody>';
const end = '</tbody></table></html>';
const entryId = randomUUID(),
  submissionId = randomUUID(),
  resultRevisionId = randomUUID();
const sourceDigest = 'sha256:' + 'd'.repeat(64);
function row(rank, submission = submissionId) {
  return (
    '<tr><td>' +
    [rank, entryId, '99.00', '0', '—', submission, resultRevisionId, sourceDigest].join('</td><td>') +
    '</td></tr>'
  );
}

test('issued ranks retain exact reported totals, unranked entries and submission order', () => {
  const other = randomUUID();
  const values = { entryId, reportedTotal: '99.00', resultRevisionId, sourceDigest };
  const rows = readQualificationRows(['header', heading, row('1'), row('—', other), end]);
  assert.deepEqual(
    [...rows],
    [
      [submissionId + '/' + entryId, { ...values, rank: 1, submissionId }],
      [other + '/' + entryId, { ...values, rank: null, submissionId: other }],
    ],
  );
  assert.throws(() => readQualificationRows([heading, row('2'), row('2'), end]), /Duplicate entry/);
});

test('unknown or incomplete qualification layouts are refused before any ranks are returned', () => {
  for (const lines of [[], [heading], [heading, row('1')], [end]]) {
    assert.throws(() => readQualificationRows(lines), /Missing or unsupported archived qualification table/);
  }
  for (const lines of [
    [heading, 'bad', end],
    [heading, end, row('1')],
    [heading, end, end],
  ]) {
    assert.throws(() => readQualificationRows(lines), /Unsupported archived qualification table/);
  }
  assert.throws(
    () => readQualificationRows([heading, '<tr><td>1</td></tr>', end]),
    /Unsupported archived qualification row/,
  );
  for (const rank of ['0', '1.0', '01', '-2', '9007199254740992']) {
    assert.throws(() => readQualificationRows([heading, row(rank), end]), /Invalid archived qualification rank/);
  }
});
