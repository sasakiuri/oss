// SPDX-License-Identifier: MIT
// Render an after-event information sheet from the immutable venue editions in a reservation.
function escapeText(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function* venueBulletin(db, reservation, cut) {
  const { workspace, candidate, publication, edition } = reservation;
  yield '<!doctype html><html lang="ja"><meta charset="utf-8"><title>会場提出成績（参考）</title>' +
    '<h1>会場提出成績（参考）</h1><p>公表予定 ID ' +
    publication +
    ' ／ 予定版 ' +
    edition +
    '</p><p>候補 ID ' +
    candidate +
    ' ／ 対象 ' +
    cut.scopeId +
    '</p>\n';
  yield '<p>未解決案件 ' +
    cut.caseReview.unresolved +
    ' ／ 裁定の適用確認待ち ' +
    cut.caseReview.applicationPending +
    '</p>\n';
  const query = db.prepare(`SELECT m.entry, m.version, v.reported FROM venue_result_members m
    JOIN venue_result_versions v ON v.workspace=m.workspace AND v.version=m.version
    WHERE m.workspace=? AND m.submission=? AND m.entry>? ORDER BY m.entry LIMIT 64`);
  const included = new Set(cut.inputSubmissionIds);
  for (const source of cut.sources) {
    yield '<section><h2>会場 ' + source.venueId + '</h2>\n';
    if (!included.has(source.submissionId)) {
      yield '<p>掲載保留 ' + source.issues.join(', ') + ' ／ 予定 ' + source.expectedEntries + '</p></section>\n';
      continue;
    }
    yield '<p>提出 ID ' +
      source.submissionId +
      '</p><table><thead><tr><th>エントリー ID</th><th>会場報告値</th>' +
      '<th>成績版 ID</th></tr></thead><tbody>\n';
    let after = '',
      count = 0;
    for (;;) {
      const rows = query.all(workspace, source.submissionId, after);
      if (!rows.length) break;
      yield rows
        .map(
          ({ entry, version, reported }) =>
            '<tr><td>' + entry + '</td><td>' + escapeText(reported) + '</td><td>' + version + '</td></tr>\n',
        )
        .join('');
      count += rows.length;
      after = rows.at(-1).entry;
    }
    if (String(count) !== source.reportedEntries) throw new Error('Frozen venue edition is incomplete.');
    yield '</tbody></table></section>\n';
  }
  yield '</html>\n';
}
