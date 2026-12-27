---
description: 会場の紙資料やオフラインの電子原本を正式な提出記録と照合します。対応表の隔離、帰属先の確定、電子成績表の再発行と誤った対応の撤回を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 保管した予選原資料の取込と重複の確認

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

保管していた原資料が見つかったときは、会場で原本と対応表を保存し、[本部で受理した会場成績](./SUBMISSIONS.md)との一致を調べます。未確認の取込がある範囲では、成績の公表が保留されます。

## 原資料と対応表を登録する

保存済みの予選原資料を再取得したときは、会場担当者が `ImportManualEvidence` で照合できます。原資料と、対象のエントリー・成績版・原資料の SHA-256 を記した会場成績表（`VenueResultSheet`）を用意します。原資料の SHA-256 は `sourceArtifactDigest`、会場成績表の SHA-256 は `recordManifestDigest` に指定します。電子媒体から復元した原資料は `originKind` に `OFFLINE_MEDIA`、紙面の写しは `PAPER` を指定します。

`import.json` は確認済みの取込コマンドです。会場成績表には現在の版または次の版を使います。[会場の提出担当者](./SUBMISSIONS.md#本部で会場と提出担当者を登録する)に `ImportManualEvidence` の任命が必要です。添付には同じアカウントの `evidence-submitter` を使います。

```sh
node packages/saika-node/src/venue-results-desk.mjs attach-source --enrollment evidence.json --scope scope.json --command import.json --file archived-original
node packages/saika-node/src/venue-results-desk.mjs attach-source --enrollment evidence.json --scope scope.json --command import.json --file venue-sheet.json
node packages/saika-node/src/venue-results-desk.mjs import-source --enrollment venue.json --command import.json
node packages/saika-node/src/venue-results-desk.mjs input-status --enrollment venue.json --job IMPORT_UUID
```

### 受付控えの読み方

控えには担当者と任命、対象の出場 ID、原資料と成績表の SHA-256、照合した提出版の ID が残ります。

| 状態              | 判断と次の操作                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `SAME_MEANING`    | 成績は一致。ほかの保留と承認状況を確かめてから公表に進む                                               |
| `PENDING`         | 正式な提出記録と照合する。訂正が必要なら新しい成績版を正式に提出する                                   |
| `CHANGED_MEANING` | 対応する提出版や帰属先の変更を確認する。本部は同じ範囲の保留がすべて解消してから、新しい候補を確認する |
| `QUARANTINED`     | 読み取れない資料または撤回した対応表。理由と控えを照合する                                             |

### 読み取れない対応表と容量の上限

`INVALID_ARCHIVE_RESULT_MAP` は、対応表が読み取れず隔離されたときの応答です。対応表の JSON は `256 KiB`、入れ子は 32 段までです。読み取りの制限時間は 5 秒です。

提出内容の対応表を読み取れない場合、会場の担当者は `input-status --job IMPORT_ID` で隔離理由と原資料・対応表のハッシュを確認してください。対応表を直したら、新しい取込 ID で提出します。

読み取り中や順番待ちの対応表は、会場ごとに 1 件までです。事務局では 1 件ずつ読み取り、ほかの 3 会場まで受付順に待機できます。`ARCHIVE_READER_BUSY` が返った場合は、読み取りが進んでから同じ申請を再送してください。その間も事務窓口は別の届出を台帳に登録できます。

複数の会場が原資料を送る場合は、事務用 Node の設定で、提出アカウントごとの保存上限 `blobOwnerQuotaBytes` を、全体の上限 `blobQuotaBytes` より小さくしてください。読み取れなかった対応表の控えは、既定で 1 会場 256 件、Node 全体で 1024 件まで保管します。件数は `archiveQuarantineLimits` の `perVenue` と `total` で設定します。件数の上限に達すると受付が HTTP 507 を返します。会場では今回の原資料を手元に保管し、事務局と既存の控えを照合してください。読み取れる対応表の受付は続きます。

`ARCHIVE_VENUE_QUARANTINE_LIMIT` は会場別、`ARCHIVE_NODE_QUARANTINE_LIMIT` は全体の上限です。両方とも正の整数で、`total` は `perVenue` 以上にします。[原本の容量と保全](./EVIDENCE.md#アップロードの上限と応答)も確認してください。

## 復元した電子原本を再処理する

会場成績表を収めた `CaptureRecord`（`EXTERNAL_RESULT`）を再処理するときは、保管したファイル全体の SHA-256 を `recordManifestDigest` に指定します。旧版で読み取れなかった記録は、更新後に同じファイルと原資料を新しい取込 ID で提出してください。新しい受付控えには、原本のイベント ID、読取版のハッシュ、前の解釈への参照が残ります。解釈で成績が変わる場合は、会場担当者が原資料と照合して正式に提出します。本部はその提出を反映した版から公表候補を作成できます。

### 複数の区画にまたがる記録

同じ会場の電子原本が複数区画の成績表を含む場合、帰属先を特定できない記録については、原本全体と該当する 1 行を添付します。受付控えの `unassignedSource.candidateScopeIds` に、公表を保留した範囲が表示されます。

帰属先を確かめた担当者は、照合理由、原本のイベント ID、ダイジェスト、帰属先を記した照合書（`ArchivedScopeAssignment`）を作成してください。帰属先の区画から、新しい取込 ID で原本全体、訂正した対応表、照合書を提出します。`scopeReview` に元の取込 ID と照合書のダイジェストを指定します。各区画の成績を取り込む任命が必要です。照合が済むと対象外の区画は公表を再開できます。対象の区画は、対応表の内容が正式な提出記録と一致するまで保留されます。

`scopeReview.inputId` と `scopeReview.documentDigest` を使い、照合書も `DOCUMENT` として指定します。`attach-source` で原本全体、訂正した対応表、照合書を 1 ファイルずつ添付してください。

## 紙と電子の重複や再発行を調べる

### 紙の補足と電子記録が一致する場合

紙の補足と復元した電子記録が重なった場合は、双方の原資料と対応表を別々に登録します。担当者は登録番号、内訳、正式な提出記録を照合してください。重複を確認した取込担当者は `withdraw-input` で保留を解消できます。`CancelJob` には照合理由を記入します。`duplicateOf` に相手の取込 ID（`inputId`）、正式な提出 ID（`submissionId`）、原資料の SHA-256（`sourceDigest`）を指定してください。取下げの控えには相手の原資料への参照が残ります。内訳や登録番号が合わない項目は個別に確認してください。

### 再発行された電子成績表の場合

電子成績表が再発行された場合は、初版と改訂版を別々に登録します。改訂版の取込が保留になったら、両版の登録番号と成績を正式な提出記録と照合してください。全件が一致したら、改訂版と同じ取込 ID と入力内容を使い、新しいコマンド ID で `import-source` を実行します。照合理由を `equivalenceReview.reason` に記入します。`equivalenceReview.reference` には参照先を3項目指定します。初版の取込 ID は `inputId`、現在の提出 ID は `submissionId`、初版の SHA-256 は `sourceDigest` です。受付で全件の一致を確認すると、控えに `SAME_MEANING` と担当者を記録し、元の候補と承認を維持します。内訳や対象者に差があれば、保留が続きます。

### 別の窓口を経由した同じ記録の場合

終了した大会の同じ記録が別の窓口から届いたときは、両方の原本を保存します。各窓口が署名した行一覧を取込要求の資料に加え、`attach-source-index` で添付してください。受付では、行一覧に記載された各行の位置と SHA-256 を保存した原本と照合します。担当者が `import-source` で初版の取込 ID と照合すると、控えの `sourceRecordComparison` に両窓口の ID と一致した元記録が載ります。

各行の位置と長さはバイト単位です。署名付きの `ArchivedSourceIndex` を `DOCUMENT` として登録し、ダイジェストを `evidenceRefs` に記載します。

```sh
node packages/saika-node/src/venue-results-desk.mjs attach-source-index --enrollment evidence.json --scope scope.json --command import.json --file index.json
```

一部の行だけが一致した場合は、改訂版の取込は保留されます。控えに載った行を確認し、残りを個別に審査してください。元の台帳の世代や記録の意味を定めた版が異なる場合は、一致件数がゼロになります。

## 誤った対応を撤回する

対象の取込を登録した本人が、そのときと同じアカウントで操作します。`ImportManualEvidence` と `CancelJob` を扱えることを確認してください。コマンドの対象と `jobId` に取込 ID を指定し、`expectedJobRevision` は文字列 `"1"` にします。

対応付けに誤りがあったときは、同じ原資料を使った後続の正式な提出版で対象者の成績を確認します。撤回する受付担当者は権限を確認し、`CancelJob` に理由を記入してください。次のコマンドで送信します。控えに `QUARANTINED`、提出版の ID、担当者、理由が残ります。

```sh
node packages/saika-node/src/venue-results-desk.mjs withdraw-input --enrollment venue.json --command cancel.json
```

`ARCHIVE_REVIEW_REQUIRES_FILED_SOURCE` が出たら、登録時の範囲と現行の版、各選手の原資料を照合します。`ARCHIVE_DUPLICATE_NOT_VERIFIED` の場合は、2 つの対応表と現在の提出記録で登録番号、区分、申告値、得点の内訳を照合してください。
