---
description: 会場の提出版から本部が帳票を作り、承認、速報発行、正式掲示、最終成績の確定を行います。作成待ち、中止、容量不足、訂正にも対応します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 会場成績から候補を作り、速報・最終成績を公表する

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

本部の担当者は[受付窓口の締め](./COVERAGE.md)と[会場成績の提出状況](./SUBMISSIONS.md#本部が受領状況と候補の入力を調べる)を確認します。Director から直接出力する帳票は[成績と印刷](../director/RESULTS.md)を参照してください。

## 帳票の用途と担当者

| `purpose`             | 作成するもの                                       | 公表の操作                                        |
| --------------------- | -------------------------------------------------- | ------------------------------------------------- |
| `LIVE_INFORMATION`    | 会場の申告値、保留理由と未解決件数を載せる参考帳票 | 候補を `export` で保存。公式順位の確定は別の手続  |
| `PRELIMINARY_RESULTS` | 個人予選の速報。許可された未決の抗議などを注記     | 承認後に `issue` で発行。正式掲示は `post` で記録 |
| `FINAL_RESULTS`       | 役員が確認した個人予選の順位表                     | 承認後に `certify` で確定・公表                   |

公表する場合は、候補作成前に公表手続の `resultRelease` に `audience: "ENROLLED_MEET_READERS"` と `profile` を指定します。`club` では承認者は 1 人で、公表も兼任できます。`audited` では別々のアカウントを持つ 2 人の承認が必要です。規定の役職は `requiredOfficialRoles` に登録します。

[端末の登録](./ENROLLMENT.md)には次の権限を使います。ファイル名は例です。

| 接続設定         | 権限と準備                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| `meet.json`      | `candidate-preparer`。候補を作成する場合は `scopeId`、`scopeDigest` と `prepareCandidates: true` を指定 |
| `reviewer.json`  | `result-reviewer`。本人と対象範囲を指定。任命に結び付ける場合は `ApproveCandidate` が必要               |
| `publisher.json` | `result-publisher`。本人、対象範囲、任命と世代を指定。発行、確定、正式掲示の操作に対応する任命を確認    |
| `evidence.json`  | 公表担当者と同じアカウントの `evidence-submitter`                                                       |
| `reader.json`    | `publication-reader`。公表版を取得する閲覧者                                                            |

## 個人予選の順位規則を確認する

`MANUAL_ADJUDICATED` の規則に従って順位を決める場合は、`QualificationRankingPolicy` を UTF-8 の JSON で用意します。規則の `calculationBundleDigest` と本部の `ENGINE` に同じファイルのダイジェストを指定します。

- `form` は `ADJUDICATED_INDIVIDUAL_QUALIFICATION_V1`。`scopeId` に成績の対象、`ruleRef` に採用条項を指定する。
- `tieBreaks` に `INNER_TENS`、`REVERSE_SERIES_X10` のうち採用する基準を優先順に並べる。どちらも使わない場合は空の配列にする。
- シリーズの逆順で比べるときは `seriesCount` にシリーズ数を指定し、それ以外では `null` にする。
- `completeTie` は同順位なら `SHARED_RANK`、役員が判断するなら `REQUIRE_DECISION` にする。

会場成績表の `qualification` に原資料の `sourceDigest` と区分を記載します。`RANKED` には `totalX10`、`innerTens`、射順どおりの `seriesTotalsX10` が必要です。得点は 0.1 点単位の整数です。資料がない同点比較用の値は `null` にします。

`DNS`、`DNF`、`DSQ`、`UNINTERPRETED` は区分とダイジェストだけを記載します。採用規則に必要な比較をすべて表現できる場合に、この順位計算を使ってください。

## 候補を予約して帳票を保存する

`CreateResultCandidate` の対象を新しい候補 ID にします。`candidate.json` に `scopeId`、`purpose`、`caseCoverageId` を含むコマンドを用意します。新しい `plannedPublicationId` と `expectedDependencyRevision` も指定します。

```sh
node packages/saika-node/src/result-candidate-desk.mjs input --enrollment meet.json --command candidate.json
```

`input` は読み取り専用です。受付確認の ID と未解決の案件数を確認し、返された `dependencyRevision` を `expectedDependencyRevision` に転記します。

```sh
node packages/saika-node/src/result-candidate-desk.mjs create --enrollment meet.json --command candidate.json
node packages/saika-node/src/result-candidate-desk.mjs review --enrollment meet.json --job JOB_UUID
```

`create` の控えにあるジョブ ID、公表予定 ID、予定版を確認します。`review` が `SUCCEEDED` なら `export` で新しいファイルに保存します。参考帳票では、掲載を保留した会場の理由も確認できます。

```sh
node packages/saika-node/src/result-candidate-desk.mjs export --enrollment meet.json --candidate CANDIDATE_UUID --output venue-results.html
```

本部では、大会が採用した順位規則に従って同点者を比較します。インナーテンの数やシリーズ順の得点が必要な場合、その値が欠けていると `review` に対象のエントリー ID と理由が表示されます。会場に原資料を照会し、訂正版を受け取ってから新しい候補を作成してください。完全同点を同順位とする規則なら、帳票には同じ順位が記載されます。役員の判断が必要な規則なら、候補の作成は保留になります。

### 作成待ちと中止

帳票の作成中も、本部で新しい案件を登録できます。受付控えや公表済みの成績表も照会できます。

```sh
node packages/saika-node/src/result-candidate-desk.mjs queue --enrollment meet.json --job JOB_UUID --format text
```

帳票が作成待ちのままなら、`queue` で担当者と先行ジョブを確認します。`--format text` を省くと JSON で出力します。先行ジョブの状態が `RUNNING` でも、現在の動作は未確認です。自分の担当なら、先行ジョブの ID、記録上の状態、保存済みの部分数が表示されます。処理が進んでいるかは、再照会して確かめてください。先行ジョブを中止する場合は、その ID と版を照合します。別の担当者の予約は `OTHER_ASSIGNMENT` と表示されるため、本部に確認してください。自分の予約だけを取り下げる場合は、自分のジョブを指定して中止します。

中止する場合だけ `cancel` を実行します。`CancelJob` の対象と `jobId` に中止するジョブの ID を指定し、理由と最新の `expectedJobRevision` を記入します。版が変わったときは `review` で `jobRevision` を調べ直します。

```sh
node packages/saika-node/src/result-candidate-desk.mjs cancel --enrollment meet.json --command cancel.json
```

中止の要求が届く前に生成が完了した場合は、控えのジョブ ID で帳票を取得できます。中止すると、`review` に `CANCELLED` と表示され、予定版は欠番になります。作成開始直後に中止しても、本部での案件の受付は続きます。

### 容量不足や再起動の後

帳票を作る前と保存中に、台帳のあるディスクの空き容量と SQLite 内で利用できる容量を確認します。書き込み後の余裕がどちらか一方でも `512 MiB` 以下なら `REPORT_STORAGE_CRITICAL` で停止します。空き容量を調べられない場合は `REPORT_SPACE_UNAVAILABLE` です。新しい役員報告も同じ検査を受けます。

帳票の生成が止まり、失敗を台帳に保存できないときは、Node のログに `STORAGE_FAULT`、ジョブ ID、SQLite のエラーが出ます。管理者が保存先を復旧したら、その ID を指定して `queue` で最後に保存された状態と版を確認してください。

`ACTIVE` で再起動すると、中断した作成処理は予約時の会場提出版を使って再開します。中止・失敗した予約は残ります。容量を復旧して作り直す場合は新しい候補 ID と公表予定 ID を使います。

## 承認者が帳票とダイジェストを確認する

承認者は `inspect` で候補 ID とダイジェストを確認し、`export` で保存した帳票を読みます。速報の場合は対象と注記も確認します。承認した内容と同じ `candidateId`、`candidateDigest` を `ApproveCandidate` に指定します。対象には新しい承認 ID を使います。

```sh
node packages/saika-node/src/result-candidate-desk.mjs inspect --enrollment reviewer.json --candidate CANDIDATE_UUID
node packages/saika-node/src/result-candidate-desk.mjs export --enrollment reviewer.json --candidate CANDIDATE_UUID --output reviewed.html
node packages/saika-node/src/result-candidate-desk.mjs approve --enrollment reviewer.json --command approval.json
```

`CURRENT_APPROVAL_QUORUM_REQUIRED` が出たら、人数に加え、別人・別アカウントの条件と現在の権限を確認します。承認者の権限が切れた場合や任命が失効した場合は、有効な権限で承認し直します。

## 公表担当者が原資料と確認記録を添付する

速報の発行と最終成績の確定にはそれぞれの権限とコマンドが必要です。公表担当者と確認した役員の任命が、対象と操作を含むことを確認します。

1. コマンドの対象を予約済みの `plannedPublicationId` にする。候補の ID とダイジェスト、`expectedPublicationRevision`、`caseCoverageId` を指定する。確認記録のアップロードには `authorityEvidenceId` を指定する。
2. `ResultAuthorityStatement` に `scopeId`、`candidateId`、`candidateDigest` を記載する。`verifierAttestations` に役員、任命の世代、根拠資料の参照を記載する。
3. 公表担当者の承認記録でコマンドの内容、確認記録のダイジェストと役員の証明を照合する。原資料と確認記録を別々に添付する。

以下は最終成績の例です。速報では `certification.json` を `preliminary.json` に置き換え、その速報の確認記録を使います。原本は役員が非公開で保管してください。

```sh
node packages/saika-node/src/result-candidate-desk.mjs attach --enrollment evidence.json --scope scope.json --command certification.json --statement statement.json --file signed-original.pdf
node packages/saika-node/src/result-candidate-desk.mjs attach --enrollment evidence.json --scope scope.json --command certification.json --statement statement.json --file statement.json
```

## 速報を発行する

個人予選の速報を発行するときは、大会が採用した速報用の手続で候補を作成します。一般抗議や得点抗議が未決の場合、手続が注記を認めていれば、帳票に「未決の抗議があります」と表示されます。会場から届いた案件 ID を受付台帳で照合できないときや、得点の解釈が済んでいないときは、該当の原資料を確認してください。

`allowAnnotatedUnresolvedProtests` が有効でも、受付範囲に該当しない案件や抗議以外の未解決案件は再確認します。`requireAllRelatedDecisionEffectsApplied` が有効なら、必要な裁定の適用が済んでいることも確認します。

速報の `IssuePreliminaryResults` は次のように送信します。発行の控えは `preliminary-issues` に残ります。

```sh
node packages/saika-node/src/result-candidate-desk.mjs issue --enrollment publisher.json --command preliminary.json
```

### 正式掲示と申立期限

掲示機が故障したときは、発行済みの速報を保ちます。代替の公式掲示先に同じ速報が表示されたことを確認し、掲示場所、実際の掲示時刻、受付窓口を証拠に残してください。

正式掲示を担当する人は、速報 ID、配布した文書のダイジェスト、掲示経路、期限規則の ID を `RecordOfficialPosting` に指定します。同じアカウントの資料提出資格で `attach-posting` を使って根拠資料を添付し、掲示の任命を受けた公表担当者の資格で `post` を実行してください。控えには掲示の確認者、任命、適用した規則と期限が残ります。同じ掲示を再送しても最初の期限を保持します。

`notice` は `OFFICIAL_POSTING` の記録です。掲示担当者の `postingAuthorityAppointmentId` と、根拠資料の `evidenceRefs` を照合します。掲示を起点とする期限が複数あるときは、大会が指定した `postingNoticePolicyId` を確認します。

```sh
node packages/saika-node/src/result-candidate-desk.mjs attach-posting --enrollment evidence.json --scope scope.json --command posting.json --file posting-proof.pdf
node packages/saika-node/src/result-candidate-desk.mjs post --enrollment publisher.json --command posting.json
```

速報掲示を起点とする期限を採用した大会では、正式掲示を確認します。締切時刻を異議申立期間に含める規則（`INCLUSIVE`）では、その時刻を過ぎてから最終成績を確定できます。含めない規則（`EXCLUSIVE`）では、締切時刻から確定できます。実掲示時刻の不確かさが残る場合や、規則が役員の判断を求める場合は確定を保留します。

## 最終成績を確定し、公表版を取得する

公表担当者が `CertifyFinalResults` を送信します。確定の控えにある承認と新しい公表版を照合してください。閲覧者は `published-export` で公表 ID を指定し、新しいファイルに保存します。

```sh
node packages/saika-node/src/result-candidate-desk.mjs certify --enrollment publisher.json --command certification.json
node packages/saika-node/src/result-candidate-desk.mjs published-export --enrollment reader.json --publication PUBLICATION_UUID --output issued.html
```

### 変更があったとき

| 状態・エラー                     | 対応                                                                               |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| `CANDIDATE_DEPENDENCIES_CHANGED` | 提出、案件、受付確認、規則のどれが変わったかを照合する。新しい入力で候補を作り直す |
| `PUBLICATION_REVISION_CHANGED`   | 公表の版を照合し、ほかの担当者による発行と重複しないことを確認する                 |
| `REVIEW_REQUIRED`                | 配布済みの版を使用する前に審査状況を確認する。訂正が必要なら新しい版を公表する     |

旧版も元の公表 ID で取得できます。[保管した順位表の再現と選考への影響](./SELECTION.md)も確認してください。

配布後は [帳票の公開状態](./PUBLICATION.md) を確認します。
