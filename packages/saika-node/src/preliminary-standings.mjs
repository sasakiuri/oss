// SPDX-License-Identifier: MIT
import { qualificationStandings } from './qualification-standings.mjs';

// Both documents use the same ranked table. The qualification renderer yields its document header first.
export function* preliminaryStandings(db, reservation, cut) {
  const table = qualificationStandings(db, reservation, cut);
  table.next();
  yield '<!doctype html><html lang="ja"><meta charset="utf-8"><title>個人予選速報</title><h1>個人予選速報</h1>' +
    '<p>公表予定 ID ' +
    reservation.publication +
    ' ／ 予定版 ' +
    reservation.edition +
    ' ／ 候補 ID ' +
    reservation.candidate +
    ' ／ 対象 ' +
    cut.scopeId +
    '</p>' +
    (cut.procedure.resultRelease
      ? '<p>公表状態の確認先 /api/v3/publications/' + reservation.publication + '/status</p>'
      : '') +
    '<p>計算規則 ' +
    cut.qualification.digest +
    '</p>' +
    (cut.caseReview.unresolvedProtests !== '0' ? '<p>未決の抗議があります。順位は暫定です。</p>' : '') +
    (cut.caseReview.applicationPending !== '0' ? '<p>裁定の反映を確認中です。</p>' : '') +
    '\n';
  yield* table;
}
