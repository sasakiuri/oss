---
description: 事務用 Node で団体名簿、補填、採用点、機器の審査、収集区間を照合します。裁定の公開用抜粋や、台帳を失った場合の証拠の扱いも説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 保管した裁定・原票・収集記録の照合

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

[バックアップを検証](./BACKUP.md#作成して控えと照合する)してから、調べる内容に応じて原本と ID を用意します。照会の結果はバックアップ作成時点のものです。裁定や成績の訂正は別途、担当役員に依頼してください。

| 引数                                             | 指定する値                                                             |
| ------------------------------------------------ | ---------------------------------------------------------------------- |
| `ARCHIVE`                                        | 検証するバックアップのディレクトリ                                     |
| `--sha256`                                       | 別に保管した台帳ファイルの SHA-256（小文字の 16 進数 64 桁）           |
| `SOURCE_DIGEST`、`SUBJECT_DIGEST`、`PLAN_DIGEST` | 資料のダイジェスト（`sha256:` に小文字の 16 進数 64 桁を続ける）       |
| `--document-sha256`                              | 手元の HTML や提出用 JSON の照合に使う SHA-256（`sha256:` を付けない） |

`export-observation-assessment` と `export-legacy-ruling` では `--sha256` が必須です。省略できる照会でも、独立した控えで目的の版を確認してください。

## 団体名簿の変更履歴を確認する

[Director で受け付けた申請](../director/RESULTS.md#団体名簿の版と変更申請)について、通知先全員の受領と裁定の反映を確認します。その後のバックアップを指定し、対象の種目 ID と団体 ID で履歴を取り出します。

```bash
node packages/saika-node/src/archive.mjs roster-history ARCHIVE EVENT_ID TEAM_ID --sha256 DIGEST
```

- `dispositions` で裁定ごとの受付番号、登録時刻、締切、根拠条項、裁定者と構成員を照合する。集計済みの個人成績は、当時の成績 ID と帰属団体を確認する。
- `latestApproval` は最後に承認された変更の裁定 ID と版を示す。承認済みの版がなければ `null`。
- 履歴が空、または `reviewRequired` が 1 件でも `true` なら終了コードは `2`。裁定の差し替え、効力の停止、反映状況を確認する。終了コード `0` には、申請を認めなかった裁定の記録も含まれ得る。

### 変更期限と承認の確認

`filingTime` は中央受付で登録した `enteredAt` と大会が採用した締切規程を照合した結果です。申請書の「Received at」とは別の時刻です。以後の申請に使う名簿を承認するには、`TIMELY` の判定が必要です。

| 締切の条件                                 | 登録時刻の扱い                                  |
| ------------------------------------------ | ----------------------------------------------- |
| 固定時刻、`INCLUSIVE`                      | 締切と同時まで `TIMELY`、その後は `LATE`        |
| 固定時刻、`EXCLUSIVE`                      | 締切より前は `TIMELY`、同時以降は `LATE`        |
| `OFFICIAL_REVIEW` または固定時刻以外の起点 | `REVIEW_REQUIRED`。担当役員が根拠資料を確認する |

`ROSTER_RULING_SOURCE_MISMATCH` が出たら、申請 ID と種目・団体、原本のダイジェスト、変更前の版を照合します。`ROSTER_REGISTER_REVISION_CHANGED` は、前回の承認と今回の申請の基準が一致しない場合に表示されます。最新の承認を [Director の次回申請用の名簿](../director/RESULTS.md#団体名簿の版と変更申請) に取り込んだか確認します。

## 中断の凍結と補填を照合する

中断区間の補填について、裁定に添付された書類を照合するには、次のコマンドを実行します。対象者の試行 ID と、原簿に載った区間 ID を指定してください。

```sh
node packages/saika-node/src/archive.mjs check-filed-interval ARCHIVE DECISION_ID ATTEMPT_ID INTERVAL_ID --sha256 LEDGER_SHA256
```

`FiledIntervalAccounting` の開始位置を含み、終了位置を含まない範囲を使います。`DOCUMENTED_FREEZE` は凍結、`ELAPSED_CREDIT` は経過時間の補填、`SEPARATE_ALLOWANCE` は別の根拠による追加時間です。

「OVERLAPPING_CREDIT」の場合は、凍結済みの時間に補填が重なっているか、複数の補填が同じ時間を覆っています。「overlaps」にある両方の書類と、重複の開始・終了位置を確認してください。位置は原簿の区間の先頭から数えたミリ秒です。「unsupportedAllowances」には、区間の原簿や凍結・補填の根拠を流用した追加時間の書類が表示されます。該当する追加時間には、独立した根拠書類が必要です。

同じ原簿に基づく書類の集計は「balance」で確認できます。凍結時間は、同じ区間を示す書類が複数あっても一度だけ数えます。補填の申請総時間は、凍結区間外で初めて計上した時間と、凍結または別の申請と重複した時間に分けて表示します。別の根拠による追加時間は集計から除きます。

対象書類がない場合や区間の原簿が異なる場合、`balance` は `null` です。`NO_OVERLAP_IN_FILED_PAPERS` なら終了コードは `0`、照合した結果に要確認事項があれば `2` です。

### 裁定案の登録と発行

裁定案で凍結済み（FROZEN_ALREADY）とした区間には、経過時間の補填を加えられません。補填が正の値の場合、事務用 Node は「FROZEN_INTERVAL_ALREADY_PRESERVED」を返します。

裁定案の対象者と区間について、事務用 Node は受付時の原票と、証拠の確定時に含めた提出書類を照合します。申請した時間が原票に記載された補填の合計時間以内でも、凍結または別の補填と重なる時間を除くと申請した時間に届かない場合、「DUPLICATE_FILED_TIME_CREDIT」を返します。

原票の範囲内の補填と、独立した根拠を持つ追加時間は、対象者を指定して裁定案として保存できます。発行には対象者の試行を管理するノードによる版の確認が必要です。現在の事務用 Node では発行を保留します。会場ですでに発行された裁定は、原本、発行時の任命、対象者と区間の資料を別の担当者が照合すると、外部で発行された事実として登録できます。対象者への適用状況は別に確認します。

## 報告値と採用点を照合する

### 報告値の出所と計算規則

裁定に添付された数値を照合するには、事務用バックアップで次のコマンドを実行します。選手のエントリー ID と、裁定で使用した原資料の SHA-256 を指定してください。

```sh
node packages/saika-node/src/archive.mjs compare-filed-readings ARCHIVE DECISION_ID ENTRY_ID SOURCE_DIGEST --sha256 LEDGER_SHA256
```

照合には、裁定を出した時点の大会規則を使います。「authority」は、その規則が採用する値の出所です。「designated」にはその出所の報告値、「readings」には比較用の報告値も載ります。「MEASURES_DIFFER」は、単位または評価基準の資料が異なるため、数値をそのまま比較できないことを示します。「REPORTED_VALUES_DIFFER」の場合は原資料と裁定を照合してください。

大会規則が再計算値を採用する場合、採点票の計算資料を裁定時の規則と照合します。得点が一致していても、計算資料の版が異なれば「DESIGNATED_PROFILE_MISMATCH」と表示します。「calculationBundleDigest」で裁定時の資料を確認できます。

`REPORTED_VALUES_AGREE` なら終了コードは `0`、それ以外の照合結果は `2` です。採用元または比較用の報告が欠けている場合も、提出された `FiledResultReading` とその根拠を確認します。

### 原票から採用点を再確認する

終結した案件の採用点を再確認するには、裁定 ID、選手のエントリー ID、観測原票のダイジェストを指定します。

```sh
node packages/saika-node/src/archive.mjs export-observation-assessment ARCHIVE DECISION_ID ENTRY_ID SOURCE_DIGEST NEW_DIRECTORY --sha256 LEDGER_SHA256
```

`SOURCE_DIGEST` には、観測を収めた `CaptureRecord` のダイジェストを指定します。`NEW_DIRECTORY` は新規の保存先です。

事務用 Node は裁定時の大会規則から機器の出力版、署名の公開鍵、得点の単位を取り出します。原票の署名と記録された得点が裁定資料に合致すると、指定先の `report/assessment.json` に原票、採用点、採用根拠、規則と計算処理の版を保存します。比較用の点数も同じファイルで確認できます。

大会規則が再計算値を指定する場合は、採点票と、発行元が署名した四象限の見本も必要です。事務用 Node は出力版ごとに、座標データの有無、単位、軸の向き、見本と原票の読み取り結果を照合します。不一致や資料の不足があれば、採用点の出力を中止します。照合を通った場合も、機器が報告した点数は「reported」で確認できます。

大会規則が観測の締切を定めている場合、事務用 Node は署名付き原票の観測時刻とその誤差から、観測が起きた時間帯を求めます。時間帯の全体が規則の認める範囲に入れば得点を採用し、全体が範囲外なら除外します。締切と同時の観測を含めるかどうかは大会規則に従います。時間帯が境界をまたぐ場合、時刻の根拠を確認できない場合、規則が役員の確認を求める場合は、役員が原票を確認します。除外または確認待ちの原票では採用点が `null`になります。

時刻の境界は `INCLUSIVE`（含む）、`EXCLUSIVE`（含まない）、`OFFICIAL_REVIEW`（すべて役員が確認）です。必要な署名と計算資料は[観測の照合仕様](../../saika-node/README.md#reproduce-an-assessment-of-an-archived-numerical-return)を参照してください。

## 機器・ソフトウェアの審査記録

機器やソフトウェアの審査資料を照合するには、事務用バックアップで次のコマンドを実行します。`SUBJECT_DIGEST` には審査した版の SHA-256 を `sha256:` 付きで指定してください。

```sh
node packages/saika-node/src/archive.mjs assessment-papers ARCHIVE CASE_ID SUBJECT_DIGEST --sha256 LEDGER_SHA256
```

通信、データの解釈、センサーの検査、校正、実機検査、大会での承認について、原票と追加提出に記録された報告を別々に確認できます。「NO_REPORT」は、その案件に該当する版の報告がないことを示します。「DIFFERING_REPORTS」がある項目は、受付番号と提出 ID から各報告の原資料を照合してください。たとえば接続成功の記録だけが提出された場合、センサーの検査、校正、実機検査、大会での承認はすべて「NO_REPORT」と表示されます。

`FiledAssessmentPaper` と根拠資料を同じ提出者・対象範囲で保存します。提出時は両方のダイジェストを `DOCUMENT` として記載します。

## 収集計画と到着した原本

`application/vnd.saika.collection-plan+json` の計画に作業領域、大会、計画と成績台帳の各 ID、順序付きの `segments` を記載します。入力元の登録と世代、対象範囲を照合してください。単に原本を案件に添付しただけでは、取得記録として集計されません。

### 保管した台帳で確認する

収集計画に記載した入力元から原本が届いたかを保管台帳で確認するには、計画を提出した案件 ID と原本のダイジェストを指定します。

```sh
node packages/saika-node/src/archive.mjs inspect-collection ARCHIVE CASE_ID PLAN_DIGEST --sha256 LEDGER_SHA256
```

計画の提出後に保存した取得原本について、入力元、世代、区間、ストリーム、開始連番を照合します。必須の区間に原本がなく、終端通知でも完了を確認できない場合、その区間の ID を表示し、終了コード 2 を返します。受領を確認できた区間には原本のダイジェストと連番を表示します。会場が署名して送った成績表も照合の対象です。成績表の明細が計画に合う原本を参照している場合は、提出 ID（`submissionId`）からその成績表をたどれます。手動で取り込んだ原本には取込 ID（`importId`）を表示します。

`REQUIRED_SOURCES_OBSERVED` は必須の入力元を観測した状態です。全区間の連番がそろっているかも調べるには、署名付きの終端通知を使います。すべての必須区間で照合が完了すると `REQUIRED_SOURCES_RECONCILED` になります。

### 開催中に予定と照合する

開催予定に登録した収集計画は、大会事務の稼働中にも照会できます。計画に実施 ID（`runId`）と版（`revision`）を記載し、予定の `collectionPlan` に提出先の案件 ID（`caseId`）と原本のダイジェスト（`planDigest`）を指定します。主催者として任命された担当者は、次のコマンドで登録後に届いた原本と未着の必須区間を確認できます。

```sh
node packages/saika-node/src/schedule-desk.mjs collection --enrollment FILE --run RUN_ID
```

初回の登録で対象範囲が決まります。[開催予定の登録](./SCHEDULE.md)より前に取り込んだ資料は集計から外れます。

### 未着の連番を再提出する

署名付きの終端通知を受け取る場合は、収集計画に入力元の公開鍵を登録します。担当者が終端通知の原本を提出すると、主催者と提出元は、その区間の未着連番を `missingRanges` で確認できます。提出元は指定範囲の原本を再提出し、区間の状態が `COMPLETE` になったことを確認してください。同じ連番に異なる原本がある場合や、終端を超える原本が届いた場合は `REVIEW_REQUIRED` と表示されます。必須区間に未着や要確認の原本があると、保管台帳の照会は終了コード 2 を返します。

提出元は `sealPublicKeys` に対応する署名を付け、`SubmitCaptureSeal` を送信します。`GET /api/v3/resources/ledger-outcomes/{sealId}/recovery-request` で再提出する範囲を確認します。`firstSeq`、`finalSeq` の両端を含めてください。[計画と署名の形式](../../saika-node/README.md#check-a-historical-interval-against-filed-compensation-papers)も参照してください。

受付記録から収集計画への参照が失われると、提出時の記録と照合できません。照合に失敗した場合、稼働中の Node は計画の照会、終端通知の提出、再提出範囲の確認に対して `COLLECTION_PLAN_REVIEW_REQUIRED`（409）を返します。原本が見つからない場合は `NOT_FOUND`（404）、原本の一部が欠けている場合は `STORAGE_FAULT`（503）です。JSON の構文に誤りがある場合は `INTERNAL_ERROR`（500）、計画 ID の形式に誤りがある場合は `INVALID_RECORD`（422）です。台帳を保管済みの写しと照合してください。

## 裁定の一部を公開する

裁定の一部を公開するには、大会で採用した公開条項を `publicExtractRule` に登録します。起案者は裁定案にその条項を記載し、`publicExtract` に公表用の整理番号、結論、理由、不服申立ての案内を入力してください。氏名、医療情報、証言などは非公開の記録に残します。役員は「Ballot desk」の「Wording for public release」で全文を読み、採決または発行に進みます。

記録担当者は公表の直前にバックアップを作成します。

```sh
node packages/saika-node/src/archive.mjs public-ruling ARCHIVE DECISION_ID --sha256 LEDGER_SHA256
```

出力にはバックアップの作成時刻、承認した公開文面、採用条項、通常の不服申立てに関する規定が載ります。個々の受取人への送達と申立期限は案件の記録で確認してください。再審査中、失効、または効力停止中の裁定は書き出せません。

再審で裁定が変わったときは、元の裁定と再審後の裁定の JSON を両方保存します。[バックアップの検証・復元](./BACKUP.md)で裁定ごとに `--decision` を指定します。

## 旧 Director の裁定を資料として添付する

旧 Director の裁定を案件資料に添付する場合は、閉じた台帳の単独のコピーと、保管時に控えた SHA-256 を用意します。旧台帳の案件 ID と裁定の追記 ID を指定し、新しいフォルダーに報告を書き出してください。

```sh
node packages/saika-node/src/archive.mjs export-legacy-ruling old.sqlite CASE_ID ENTRY_ID new-folder --sha256 DIGEST
```

`new-folder/report/ruling.json` には、旧台帳のハッシュ、スキーマ版、案件 ID、追記 ID と、その裁定の内容が入ります。受付担当者は資料を提出した当事者を指定し、[`receipt-evidence.mjs submit`](./EVIDENCE.md#原本を添付する) で報告を添付してください。旧台帳の役員名は当時の記載として保存します。現在の大会の裁定には、任命された役員による別の手続が必要です。後日照合するときは、同じ旧台帳と ID から報告を書き出し、`receipt-evidence.mjs compare` に渡します。

## 台帳を失ったときの部分的な照合

`inspect-result` と `inspect-return` では手元のファイルを調べます。どちらも照合結果は `PARTIAL_EVIDENCE` です。`--document-sha256` を指定しなかった場合、`independentDocumentDigestMatched` は `null` です。

### 本部に公表時の HTML がある場合

会場の台帳とバックアップを失い、本部に公表時の HTML が残っている場合は、次のコマンドで帳票に印刷された版と公表予定 ID を確認できます。HTML の SHA-256 を別に保管していれば `--document-sha256` で指定します。紙の写しや回収した原本は、ファイルごとに `--paper` で指定してください。

```sh
node packages/saika-node/src/archive.mjs inspect-result issued.html --paper venue-original.json --paper independent-scan.pdf
```

個人予選の順位表では、各行の順位、合計、会場提出 ID、成績版 ID と原資料の SHA-256 を確認できます。`missingSourceDigests` には、順位表が参照する原資料のうち、渡したファイルで照合できなかったものが残ります。会場提出成績の参考帳票では、原資料の一覧は確認できません。紙をスキャンした場合は、写しに記載された値と順位表を目視で照合し、差異を記録してください。

照合結果は部分的な証拠として扱います。公表の効力、元の取得履歴、過去の裁定は未確認です。補足の判断が必要な場合は、新しい案件に残存帳票、紙の写し、照合結果を添付し、権限のある担当者が確認できた事実と不足資料を裁定に記録します。元の版と新しい受付番号・裁定 ID を別々に保管してください。

### 会場に提出用 JSON がある場合

事務用 Node の台帳を失い、会場に成績の提出用 JSON が残っている場合は、次のコマンドで提出内容と原票の写しを照合できます。

```sh
node packages/saika-node/src/archive.mjs inspect-return venue-sheet.json --paper venue-original.json
```

提出ファイルのハッシュを別に保管している場合は `--document-sha256` で指定してください。`missingSourceDigests` には写しが見つからない原票のハッシュが表示されます。`entriesWithoutSourceDigest` には、原票のハッシュが記載されていない参加記録の ID が表示されます。大会事務局での受領、公表、裁定とその履行は、それぞれの控えで確認してください。

会場の提出ファイルからは操作履歴を復元できません。照合結果の `commandHistory` に `NOT_AVAILABLE_FROM_RETURN` と表示された場合は、Node の操作台帳を確認してください。
