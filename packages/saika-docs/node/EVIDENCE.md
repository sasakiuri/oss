---
description: 受付と証拠提出の権限、紙資料の電子化、原本の照合、転送中断、保全指定と解除、成績の原資料の保存期限を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 案件の原本・証拠の提出と保全

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

[Director で受けた申告](../director/RECEIPTS.md)に、受付担当者が原本を添付します。紙や口頭の申告は、受領時の記録と原本の保管場所を残してください。ここで確認できるファイルの一致と、出所や判断の有効性は分けて記録します。

## 端末の接続設定

[登録した権限](./ENROLLMENT.md)ごとに非公開の接続設定ファイルを用意します。原本の提出と照合では次の 2 つを使います。

| 設定ファイルの例 | `permission`         | 用途                                 |
| ---------------- | -------------------- | ------------------------------------ |
| `clerk.json`     | `case-clerk`         | 自分の窓口で入力した案件の確認と追記 |
| `evidence.json`  | `evidence-submitter` | 原本のアップロードと照合             |

両方に同じ `origin`、`workspaceId`、`meetId`、`principalId`、`serverPublicKeySha256` を設定します。`origin` は `https://office.example:8443` のように HTTPS の接続先だけを指定します。`/api/v3` は付けません。

`serverPublicKeySha256` は Node の公開鍵（DER 形式の SubjectPublicKeyInfo）の SHA-256 です。別経路で照合した値を小文字の 16 進数 64 桁で指定します。鍵を更新した場合は新しい値を再確認してから両方の設定を更新し、再接続します。

証明書、秘密鍵、権限ごとのトークンは [窓口の接続ファイル](./ENROLLMENT.md#窓口の接続ファイルを配置する) に従って指定します。

## 原本を添付する

`filing.json` に v3 のコマンドを用意します。`targetId` と `payload.caseId` には同じ案件 ID を指定し、確認した案件の版を使います。

| 添付するもの               | コマンドと記録内容                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------- |
| 当事者からの証拠           | `RecordPartySubmission` で `submissionKind` を `EVIDENCE` にする。提出者と原本の出所を記録する          |
| 聴聞の議事録・回答書       | `RecordPartySubmission` で `RESPONSE` と `hearing` を使う。応答・辞退や閲覧を拒んだ資料の理由を記録する |
| 紙・口頭の判断に関する証言 | `RecordExternalDecisionEvidence` を使う。申告された判断者と時刻、その根拠、要旨を証言ごとに記録する     |

当事者の提出では `evidenceRefs` に `DOCUMENT` を 1 件指定します。外部判断の証言では `documentDigest` を使います。紙資料の電子化では資料番号、採取者、採取日時を `text` に残します。ページ・表裏・向き、保管先、引き渡しごとの両当事者と時刻も記録してください。不明な点は不明と明記します。

```sh
node packages/saika-node/src/receipt-evidence.mjs submit --clerk clerk.json --submitter evidence.json --file paper-scan.pdf --command filing.json
```

保存された案件 ID、追記 ID、ダイジェストを控えます。受付画面の「Case history」で原資料の記録を読み返せます。案件の版が変わった場合は、最新の履歴を照合してから新しいコマンドを作ります。

### 手元の資料と保存した原本を比べる

追記の原本は `--entry`、最初の受付に添付した原本は `--intake-document` を使います。どちらか 1 つを指定してください。

```sh
node packages/saika-node/src/receipt-evidence.mjs compare --clerk clerk.json --submitter evidence.json --file returned-scan.pdf --case CASE_UUID --entry ENTRY_UUID
node packages/saika-node/src/receipt-evidence.mjs compare --clerk clerk.json --submitter evidence.json --file returned-scan.pdf --case CASE_UUID --intake-document sha256:DIGEST
```

終了コードは `0` がバイト単位で一致、`2` が不一致、`1` が照合処理のエラーです。署名者や出所、紙の原本が誰の手元にあったかは別に確認します。

### 受付の間隔を照合する

自分が台帳に保存した2件の間隔を調べるには、案件 ID を受付順に指定します。Node はその間に同じ大会の別の担当者が受付をした時刻も照合します。レポートに載る案件は、指定した2件です。`--max-drift-ms` には、照合に使う許容差をミリ秒で指定してください。

```sh
node packages/saika-node/src/receipt-evidence.mjs clock-interval --clerk clerk.json --from-case FIRST_CASE_ID --to-case SECOND_CASE_ID --max-drift-ms TOLERANCE_MS
```

`SAME_EPOCH` の場合は、台帳への保存間隔の下限と上限がナノ秒で表示されます。再起動をまたぐと `CLOCK_EPOCH_CHANGED`、途中の受付で時計のずれが許容差を超えると `WALL_CLOCK_REVIEW_REQUIRED` が表示されます。どちらの場合も間隔は算出できません。担当者は、申告の原本や当事者の受領控えと照合して期限を確認してください。

`clock-interval` の終了コードは、保存間隔を算出できたときが `0`、算出できないときが `2` です。

## 転送が止まったとき

同じコマンド ID・内容・原本を使い、受信済みの位置から再開します。新しい申告を作る前に、元のコマンドの結果を確認してください。

資料の送信中に証明書の期限が切れたら、原本と送信に使った申告ファイルを保管してください。受付端末の証明書が期限切れの場合、管理者は証明書を更新し、旧証明書の権限を取り消します。元の担当者、大会、作業領域、権限を指定して新しい証明書を登録し、端末の接続設定を更新してください。受付用 Node の証明書か、その発行元の証明書が期限切れの場合は、Node の管理者に更新を依頼します。申告とアップロードが有効な間は、同じファイルで再実行すると、受信済みの続きから送信できます。

### アップロードの上限と応答

`evidence-submitter` が API で原本を送る手順です。開始と完了には別々のコマンド ID を使います。[再送](./ENROLLMENT.md#api-でコマンドを送るとき)では、そのコマンドの ID と内容を維持します。

1. `BeginBlobUpload` で `uploadId`、サイズ、ダイジェストと対象範囲を指定する。後続の URL の `{id}` には `uploadId` を使う。ファイルは最大 `512 MiB`。
2. `PUT /api/v3/blob-uploads/{id}/content` へ 1 回 `1 MiB` 以下で送る。`Content-Type: application/octet-stream` と `Content-Range: bytes START-END/TOTAL` を指定する。`Content-Encoding` は付けない。
3. `GET /api/v3/resources/blob-uploads/{id}` で次の開始位置 `acceptedOffset` を確認する。値は 10 進数の文字列。全バイトを送り終えたら `CompleteBlobUpload` で検証し、`VERIFIED` を確認する。

開始位置は 0 から数え、末尾のバイトも範囲に含めます。たとえば 6 バイトを 2 回に分ける場合、最初の 2 バイトは `bytes 0-1/6`、残りは `bytes 2-5/6` です。同じ範囲に同じ内容を再送しても重複しません。

| 応答                                                                         | 対応                                                                                                      |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `400 INVALID_CONTENT_RANGE`                                                  | 開始・終了位置と全体のサイズを確認する。範囲が `1 MiB` を超える場合や、本文の長さと合わない場合も該当     |
| `413 BLOB_TOO_LARGE`、`TOO_LARGE`                                            | 前者は原本のサイズ、後者は送信した本文のサイズを確認する                                                  |
| `415 UNSUPPORTED_MEDIA_TYPE`                                                 | `Content-Type` を確認し、圧縮せずに送る                                                                   |
| `413 BLOB_QUOTA_EXCEEDED`、`BLOB_OWNER_QUOTA_EXCEEDED`                       | [全体またはアカウントごとの容量](./README.md#nodejson-を作る)を確認する。予約分と保全した受信分も含まれる |
| `409 UPLOAD_OFFSET_MISMATCH`、`UPLOAD_INCOMPLETE`                            | `acceptedOffset` と未送信の範囲を照合し、足りない部分を送る                                               |
| `409 UPLOAD_ID_CONFLICT`、`UPLOAD_SIZE_MISMATCH`、`UPLOAD_METADATA_MISMATCH` | 送信先の ID と開始時に申告したサイズ・ダイジェストを確認する                                              |
| `409 CHUNK_CONFLICT`、`BLOB_DIGEST_MISMATCH`                                 | 同じ範囲の内容が異なるか、原本全体のハッシュが一致しない。再送を止め、原本を照合する                      |
| `410 UPLOAD_EXPIRED`                                                         | 期限切れまたは取り消し。原本と保全状況を確認し、受付担当者と再提出を調整する                              |

受信中に内容の不一致で隔離されると、状態は `FAILED` になります。`409 UPLOAD_QUARANTINED` が出たら同じ送信先への追記はできません。検証済みの範囲に異なる内容を再送した場合、元の `VERIFIED` の記録は変わりません。

## 証拠を保全する

審理に使う資料の転送が中断したときは、案件に割り当てられた保全担当者が Node の `HoldEvidence` でアップロードを保全できます。保全中に転送期限を過ぎても、受信済みのバイトは残ります。保全記録から受信分を取得し、予定サイズと照合して未受信の範囲を確認してください。容量不足で新しい資料を保存できない場合も、保全中の資料は残ります。

`evidence-custodian` の任命と担当案件を確認します。新しい `holdId` を対象にし、案件 ID と理由、対象のアップロード ID を `evidenceIds` に指定します。資料は同じアカウントのものを使い、案件が対象範囲に含まれることを確認します。

資料の削除依頼が届いたら、受付担当者は対象の写しとその用途を案件への申述として記録します。保全担当者は Node の `GET /api/v3/resources/evidence-holds?caseId=案件ID` で保全対象と理由を照合してください。外部機関が所管する案件では、大会が採用した手続に従って指定先に付託します。依頼の受付と付託の後も、原資料の保全は続きます。

### 保全した受信分を照合する

提出資料のハッシュや出所に食い違いがある場合は、保全担当者が案件と資料を指定し、理由を記録して保全します。事務用 Node の `receipt-evidence.mjs inspect-hold` に担当者の接続設定、案件 ID、保全 ID、アップロード ID を渡してください。受信時に申告されたサイズと SHA-256 を、実際に受け取ったデータの値と照合できます。`FAILED` は隔離中、`VERIFIED` は転送内容の一致を示します。署名者や出所は原資料で確認し、判断根拠を案件に記録してください。

```sh
node packages/saika-node/src/receipt-evidence.mjs inspect-hold --custodian custodian.json --case CASE_UUID --hold HOLD_UUID --upload UPLOAD_UUID
```

`inspect-hold` には有効な保全 ID が必要です。`uploadState` が `VERIFIED` の場合の終了コードは `0` です。未完了・期限切れ・隔離中は `2`、検査できなければ `1` です。期限切れで `CANCELLED` になった場合も、保全中は `receivedSize` と `expectedSize` を比較できます。

API では `retainedByHold: true` が保全中の受信分を示します。`GET /api/v3/resources/evidence-holds/{id}/uploads/{uploadId}/received` で取得できます。

資料の一部を回収できない場合は、照合結果の JSON を保存してください。受付担当者はそのファイルを同じ案件に添付し、欠けている部分と、回収不能と判断した根拠を記録します。担当役員は照合結果を審理資料に含めてください。裁定には、受信分で確認できた事実と、どの範囲を採用または除外したか、その理由を記載します。裁定を当事者に通知した後も、元の資料には実際の受信量が残ります。

### 保全を解除する

保全の解除には、保存義務と係属中の手続を確認した記録が必要です。解除の決裁文書と理由を添えて `ReleaseEvidenceHold` を実行します。同じ資料に複数の保全指定がある場合、最後の指定を解除するまで受信分を保持します。

対象の `holdId`、`expectedHoldRevision: "1"`、`authorityDecisionId` と理由を指定します。承認記録には決裁の資料と確認の根拠を添え、`retentionCleared` と `proceedingsCleared` を確認します。解除後も検証済みの原本と隔離中のデータはそれぞれの状態を保ちます。未完了の転送は最後の保全解除後、通常の期限処理の対象に戻ります。

## 成績の原資料の保存期限を確認する

大会で定めた原資料の保存期限が来たら、保全担当者は事務用 Node の台帳で、どの帳票がその資料を使っているかを確認できます。会場提出資料または採用した計算規則の SHA-256 と、大会の保存記録にある期限（UTC）を指定してください。

```sh
node packages/saika-node/src/source-retention.mjs /office/ledger.sqlite3 sha256:HEX --retain-until 2026-12-02T10:00:00Z --follow
```

次の順に判定します。`reviewedAt` と結果を大会の保存記録に添付してください。どの状態でも、このコマンドは原本を削除しません。

| `state`                    | 判定と対応                                                            |
| -------------------------- | --------------------------------------------------------------------- |
| `WITHIN_RETENTION_PERIOD`  | 期限前。ミリ秒未満の端数がある期限は、次のミリ秒に達するまで期間内    |
| `WAIT_FOR_JOBS`            | 帳票の作成待ち・作成中。`activeJobs` のジョブ ID と候補 ID を確認する |
| `EVIDENCE_HOLD`            | 保全指示が有効。`activeHoldIds` の ID から指示を確認する              |
| `RETAIN_VERIFIED_ORIGINAL` | 確認済みの原本を台帳に残す                                            |

`--follow` で繰り返し確認するのは `WAIT_FOR_JOBS` の間だけです。約 0.5 秒ごとに確認し、判定、対象のジョブ、保全指示のいずれかに変化があれば新しい行を出力します。保存期限や保全解除を待つ場合は、その時点でもう一度実行してください。
