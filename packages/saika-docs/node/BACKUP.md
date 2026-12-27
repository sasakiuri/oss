---
description: Node の台帳と添付資料を保全し、独立した受付控えや裁定書と照合して、読み取り専用の復元先で確認する手順です。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 受付台帳のバックアップと復元

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

[事務用 Node](./README.md) の管理者と保管担当者が使う手順です。Director の大会データは [Director 成績・データ保管ガイド](../director/RESULTS.md)を参照してください。初めてのときは[架空の原票で復旧演習](./OFFICE.md#復旧演習)を行います。

## 保存するものを分ける

| 保管するもの               | 注意点                                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------- |
| 台帳と添付ファイル         | `archive.mjs create` で作成したバックアップに含まれる。元の台帳と別の媒体で保管する    |
| バックアップの照合値       | 出力の `file.sha256` を大会名、会場、作成日時と一緒に別の場所で保管する                |
| 受付控え、裁定書、送達記録 | バックアップとは別に、取得した JSON 全体を改変せずに保管する。紙の原本や所在も記録する |
| 設定、権限の登録簿、TLS 鍵 | 台帳のバックアップに含まれない。担当者と保管場所を別途決める                           |

受付担当者は「Receipt desk」で案件を開き、「Download original receipt」を押して受付時の控えを保存します。追記後でも受付時の内容を取得できます。API では `GET /api/v3/resources/cases/{id}?revision=1` を使用します。

## 作成して控えと照合する

配布物の展開先で実行します。例では `data/ledger.sqlite3` が現行の台帳で、`/archives/meet-01` は新しい保存先です。作成先と復元先にはそれぞれ未作成のディレクトリを指定します。

```sh
node packages/saika-node/src/archive.mjs create data/ledger.sqlite3 /archives/meet-01
node packages/saika-node/src/archive.mjs verify /archives/meet-01 --sha256 LEDGER_SHA256 --receipt receipt.json --decision decision.json
```

`LEDGER_SHA256` には別の場所で保管した `file.sha256` の値を使います。`--sha256` を省略するとバックアップ自身の目録とだけ照合するため、古い状態でも壊れていないものは検証を通ります。送信側と受信側がともに古い状態へ戻った場合も、各控えがあれば復元対象との違いを確認できます。

`verify` と `restore` では手元の控えごとに次の引数を追加します。各ファイルには `256 KiB` 以下のローカルの通常ファイルを指定してください。

| 引数              | 照合する原本                                                | 一致した結果                  |
| ----------------- | ----------------------------------------------------------- | ----------------------------- |
| `--receipt FILE`  | 受付番号、原票の参照、時刻の根拠、担当者を含む受付時の控え  | `verifiedReceipts` に受付番号 |
| `--decision FILE` | `GET /api/v3/resources/decisions/{id}` で取得した裁定書全体 | `verifiedDecisions` に裁定 ID |

控えに対応する記録がない場合や内容が違う場合は、復元先を作る前に処理が止まります。後日の追記、送達や適用の記録は別に照合します。

バックアップの作成・検証・復元の際に、Node は保全指定と保存対象の資料番号を照合します。転送途中の資料は、受信済みと記録した位置までデータが連続しているかを検査します。保全対象や受信済みの部分に欠落があると処理が止まります。

### 保管先の独立性

元台帳とバックアップの保管先を調べるには、`archive.mjs` の `verify` に `--compare-storage-with 元台帳のパス` を追加してください。ワークスペース ID と大会 ID が一致するバックアップ同士の比較には、相手側の `snapshot/ledger.sqlite3` を指定します。`storageComparison.filesystem` が「SAME」なら同じファイルシステム上にあります。「DIFFERENT」でも、1台のディスクを分割している場合があります。判別できない場合は「UNKNOWN」です。独立した保管先として数える前に、実際の媒体と、一方の故障が他方に及ぶ範囲を確認してください。

### 5 分ごとに保全する

受付台帳を定期的に保全するときは、保管担当者が台帳とバックアップ先の物理媒体を確認します。確認記録は JSON で作成します。台帳と保存先フォルダーの絶対パスを、それぞれ `sourcePath` と `archiveRoot` に記入します。各媒体の識別名（`sourceMedium`、`archiveMedium`）、確認者（`verifiedBy`）、確認の根拠（`basis`）も記入してください。保全の受領記録を置くフォルダーは、保存先が使えない間も読める場所に用意してください。

`protect` は元の台帳と保存先が別のファイルシステムにあるかを検査します。`RECEIPTS` には台帳と保存先の組ごとに専用の非公開ディレクトリを用意します。

```sh
node packages/saika-node/src/archive.mjs protect DATABASE ARCHIVE_ROOT --storage-evidence media.json --archive-receipt RECEIPTS
node packages/saika-node/src/archive.mjs protection-status ARCHIVE_ROOT --archive-receipt RECEIPTS
```

定期ジョブから 5 分ごとに `protect` を実行します。成功するたびに新しいバックアップが作られ、再読込で検証した範囲が受領記録に残ります。保存に失敗したときは直前の検証結果が返ります。`protection-status` では最後に検証できたコピーの取得開始からの経過時間を `recoveryPointAgeMs` で確認します。

| `state`                  | 確認点                                                              |
| ------------------------ | ------------------------------------------------------------------- |
| `WITHIN_TARGET`          | 最後の保全から 300,000 ミリ秒以内                                   |
| `RECOVERY_POINT_OVERDUE` | 5 分を超えた。最後に保全した受付範囲と会場ごとの連番を確認する      |
| `NO_VERIFIED_ARCHIVE`    | 検証済みの受領記録がない。経過時間は `null`                         |
| `CLOCK_UNCERTAIN`        | 端末の時刻が直近の確認時刻より前。経過時間は `null`。時計を照合する |

## 復元候補を選ぶ

### 受付・裁定・送達ごとに照合する

元の台帳が使えず、復元に使うバックアップを選ぶ場合は、事務用 Node の `archive.mjs compare-records` で候補ごとに照合します。バックアップ作成時に控えたハッシュと、別に保管した受付控えや裁定書を指定してください。結果には控えごとの受付番号または裁定 ID と版が載ります。`MATCH` は一致、`MISSING` はその候補に記録がないこと、`DIFFERENT` は内容の違いを示します。照合結果と控えを保管し、控えを用意できなかった記録は未確認として引き継いでください。

裁定の送達を照合するときは、担当者が別に保管した送達記録（`notices` から取得した JSON）を `--notice` で指定します。案件の版と裁定書が一致していても、送達前のバックアップには受領の記録がありません。照合結果の案件 ID、裁定 ID、送達記録 ID を控えと突き合わせてください。

```sh
node packages/saika-node/src/archive.mjs compare-records /archives/meet-01 --sha256 LEDGER_SHA256 --receipt receipt.json --decision decision.json --notice service-notice.json
```

`--notice` は `compare-records` で使います。送達記録も 1 ファイル `256 KiB` 以下です。終了コードは `0` がすべて一致、`2` が欠落または相違、`1` が照合処理のエラーです。

### 同じ案件の履歴を比較する

2つのバックアップに同じ案件があるときは、事務用 Node の `archive.mjs compare-case` に両方の保存先と案件 ID を指定します。`--sha256` に1つ目、`--other-sha256` に2つ目のバックアップのハッシュを入力してください。`commonThrough` は両方で一致した最後の案件版、`firstDifference` は最初に内容が分かれた版を示します。

```sh
node packages/saika-node/src/archive.mjs compare-case /archives/left /archives/right --case CASE_ID --sha256 LEFT_DIGEST --other-sha256 RIGHT_DIGEST
```

`MATCH` は受付と連続した案件版の一致、`MISSING` は両方に案件がない状態です。`LEFT_ONLY_REVISIONS` または `RIGHT_ONLY_REVISIONS` は片方に続きの版があります。個別の裁定書の版は `compare-records` で照合します。

`DIVERGED` が出たら両方のバックアップを保管し、それぞれの書き込み元と世代、食い違う記録を照合します。復元先を分けて受付控えや裁定書と突き合わせ、どの記録を採用するかは担当役員に引き継いでください。

## 台帳を復元して読み取る

受付用 Node は既存の台帳で受付を再開する前に、書き込み済みの変更を含めて SQLite の整合性と外部キーを検査します。検査に失敗したら、管理者は元の台帳と同じ場所にあるジャーナルを一緒に保全してください。別に控えたハッシュと受付控えでバックアップを照合し、新しいフォルダーに復元して `RECOVERY` モードで記録を確認します。

```sh
node packages/saika-node/src/archive.mjs restore /archives/meet-01 /recovery/meet-01 --sha256 LEDGER_SHA256 --receipt receipt.json --decision decision.json
```

復元された台帳は `RECOVERY_HOLD` です。`ACTIVE` では起動できません。照会端末には、次の条件に合わせた `recovery.json` を用意します。

- `database` は復元先の `recovery/ledger.sqlite3`。この例では `/recovery/meet-01/recovery/ledger.sqlite3`。
- `mode` は `RECOVERY`。作業領域と大会の ID は元の台帳に合わせる。
- `profileId`、TLS 鍵、証明書、端末の接続権限は照会端末用に別に用意する。

`RECOVERY` と `REPLAY` では、台帳に記録された受付用サービスの `profileId` と TLS 公開鍵のどちらか一方でも再利用すると起動できません。証明書を更新した場合も鍵の使い回しに注意してください。

元のサービスの識別情報が台帳に残っていない旧版では、別に保管した次の値を `recoverySourceIdentity` に指定します。

- `profileId` は元のサービスの UUID
- `publicKeySha256` は元のサーバー証明書から取り出した公開鍵（DER 形式の SPKI）の SHA-256。小文字の 16 進数 64 桁で、区切り記号は付けない

[端末の登録で使う証明書の指紋](./ENROLLMENT.md#発行申請の項目)とは対象と表記が異なります。[保管していた公開証明書からの取得方法](../../saika-node/README.md#back-up-and-restore)を参照してください。識別情報が不明な場合も、ローカルでバックアップの検証はできます。

### 通信仕様と SDK の照合

復元端末で使う通信仕様と SDK の版を固定する場合は、検証済み配布物の `distribution.json` にある `officeProtocolSha256` を別に保管してください。復元時は `archive.mjs restore` に `--protocol-sha256 保管した値` を付けます。復元した台帳を開くときも、`main.mjs --config recovery.json` に同じ引数を付けてください。端末に入っている SDK が保管した値と一致すれば、処理が進みます。

対象の一覧は `node packages/saika-node/src/archive.mjs protocol-info` で確認できます。`verify` でも `--protocol-sha256` を指定できます。不一致なら台帳へのアクセス前に処理が止まります。配布物全体の照合値は[導入時](./OFFICE.md#導入試験と展開)に確認します。

### 設定ファイルや接続資格を失ったとき

受付用 Node の設定ファイルを失い、元の台帳が残っている場合は、事務用配布物の `archive.mjs create` で元の台帳からバックアップを作成します。`verify` に `--receipt` で別に保管した受付控えを指定してください。出力の `metadata.workspaceId` と `metadata.meetId` を設定ファイルの控えと照合し、元の台帳のパスを確認してから設定を戻し、受付用 Node を起動します。

有効な接続資格を再設定できるまでは紙の受付簿を使い、原票の番号と中断時刻を保管担当者に伝えます。台帳を読み出せない場合は元の媒体を保全します。[会場間の同期を復旧する場合](./VENUES.md#受信側の台帳を復旧する)は、相手の受領位置も照合してください。

受付を締めた時点のバックアップと集計表は、[事務局の引き継ぎと大会の終結](./CLOSEOUT.md)で使います。

台帳とバックアップの両方を失った場合は、[公表時の HTML や提出用 JSON で確認できる範囲](./ARCHIVE.md#台帳を失ったときの部分的な照合)を調べます。
