---
description: 個人用の記録、欠番・保存失敗時の対処、共有時の割り当て、模擬大会の時計、署名付き得点の再生と審査を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 個人の模擬入力と得点の再生

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

実際の大会と別の保存先を用意します。新しく値を入力して経過を追うには [個人用の記録](#個人用の記録を始める)、保存済みの得点と進行を検証するには [模擬大会の再生](#保存済みの得点で模擬大会を再生する)を使います。以下のコマンドはリポジトリのルートか配布物の展開先で実行します。

## 個人用の記録を始める

外部回線やブローカーを使わず、この PC だけで記録する例です。`personal` には、まだ存在しないディレクトリを指定します。利用者名と入力元の名前はそれぞれ 1〜160 文字です。

```sh
node packages/saika-node/src/solo.mjs init personal --person "利用者名" --device "模擬入力元"
node packages/saika-node/src/main.mjs --config personal/node.json
```

`init` の結果にある `device` を控えます。2 行目のコマンドで `profile` が `solo` の Node が起動します。ターミナルを開いたままにし、別のターミナルから入力してください。

### 入力ファイルを渡す

次の形式で `sample.json` を作ります。`sourceInstanceId`、`sourceGeneration`、`streamId` は `device` から写します。`eventId` は新しい入力ごとに別の UUID を使います。`sequence` は `"1"` からの連番を文字列で、`value` は整数で指定します。1 ファイルの上限は `64 KiB` です。

```json
{
  "format": "saika.solo.simulator.v1",
  "sourceInstanceId": "00000000-0000-4000-8000-000000000011",
  "sourceGeneration": "00000000-0000-4000-8000-000000000012",
  "streamId": "00000000-0000-4000-8000-000000000013",
  "eventId": "00000000-0000-4000-8000-000000000014",
  "sequence": "1",
  "value": 98
}
```

```sh
node packages/saika-node/src/solo.mjs submit personal sample.json
node packages/saika-node/src/solo.mjs receipt personal RECEIPT_ID
node packages/saika-node/src/solo.mjs history personal
```

`RECEIPT_ID` は `submit` が返した `receiptId` に置き換えます。`receipt` で処理結果を確認してから `history` で本人と履歴を照合してください。

| `outcome`                     | 次に確認すること                                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QUEUED`、`PENDING`           | 保存結果がまだ出ていない。Node が動作していることを確認し、同じ受付 ID で照会する                                                                       |
| `SAVED`                       | 保存済み。途中に欠番があると、その直前までが履歴に表示される                                                                                            |
| `DUPLICATE`                   | すでに同じ入力がある。二重には記録されない                                                                                                              |
| `SIMULATOR_SEQUENCE_CONFLICT` | 同じ番号などに異なる原本がある。入力元と番号、原本の内容を照合する                                                                                      |
| `INVALID_SOLO_SAMPLE`         | 形式、連番、値を確認する                                                                                                                                |
| `STORAGE_FAULT`               | `unconfirmedBytes` と原本を控える。保存先を復旧し、`node packages/saika-node/src/solo.mjs retry personal RECEIPT_ID` を実行して同じ ID で結果を確認する |

たとえば 2 番が先に保存された場合、1 番が届くまで履歴は空です。履歴は 1 回に最大 100 件です。続きは `history personal --after 番号` で、直前のページの最後の番号を指定します。入力元の交換後は通算の `position` を使います。ログアウトで取得が止まったときは、同じ設定で Node を起動し直します。

## 入力元を交換・共有する

### 同じ PC で入力元を交換する

`node packages/saika-node/src/solo.mjs sources personal` で現在の区間を確認します。交換前の `previousSegmentId` と最終番号 `finalSeq`、新しい入力元 `device` を[交換用の JSON](../../saika-node/src/records/personal/solo-source-changes.mjs) に指定します。`workspaceId`、`meetId`、`profileId`、`attemptId` は現在の設定と合わせ、`changeId` には新しい UUID を使います。

```sh
node packages/saika-node/src/solo.mjs replace-source personal change.json
node packages/saika-node/src/solo.mjs sources personal
```

受付結果を確認します。新しい入力元では 1 番から始めます。以前の区間の欠番は `missingRanges` で確認できます。後から届いた入力はその区間の最終番号まで保存されます。次の共有・別 PC への転送ではこの交換操作を使えません。

### 同じ入力元を複数の区画で順に使う

複数の区画で同じ模擬入力元を順に使う場合は、初回登録時に `--shared` を付けます。登録担当者は `registry` フォルダーを別に保管し、`simulator-registry.mjs` で割り当てを管理します。取得担当者とは署名付きのファイルを交換します。秘密鍵は渡さないでください。

共有時は `solo.mjs history` の `current` で現在の割り当てを確認します。模擬入力には `current` の `claimId`、`cellId`、`stationId` も指定してください。模擬位置を変更した後も、前の区間の続きから連番を付けてください。`assignments` には変更前後の区間が残ります。

| `node packages/saika-node/src/simulator-registry.mjs` に続ける引数 | 目的                               |
| ------------------------------------------------------------------ | ---------------------------------- |
| `inspect registry`                                                 | 現在の割り当てを確認する           |
| `submit registry COMMAND.json`                                     | 割り当ての要求を記録する           |
| `receive registry RECEIPT.json`                                    | 取得側からの署名付き応答を記録する |
| `query registry COMMAND_ID`                                        | 元の要求の状態を照会する           |

登録担当者は返された `packet` だけをファイルに保存し、取得担当者に渡します。取得担当者は `solo.mjs submit` に渡してから `solo.mjs receipt` で結果を読み、出力全体を登録担当者に返します。登録担当者はその控えを `receive` で読み取ります。応答が失われたら `query` を使い、変更が保留中なら元の要求を再送します。

1. `ClaimResource` で対象の入力元と区画を指定し、割り当てが `CONFIRMED` になるまで照会と応答を続ける。
2. `ConfirmBinding` で模擬位置を登録する。入力前に `current` を照合する。
3. `BeginResourceRelease` に理由を記録し、欠番を解消する。解除の控えを照合し、`ConfirmResourceReleased` で確定してから次の世代に割り当てる。

### 取得と履歴を別の PC に分ける

模擬入力の取得と履歴の保存を別の PC で行う場合は、両側の `node.json` で `simulatorExchange` に通信設定ファイルを指定します。この方式と `--shared` は併用できません。本人、入力元、世代、ストリーム、割り当ての ID を両側で照合してください。取得側は受信側が止まっていても原本を保存します。受信側は原本を確認して履歴に反映し、保存した連番を取得側に返します。

初回起動前に取得側の作業領域、大会、本人、入力元と各区間の ID を、空の台帳を使う受信側に設定します。プロファイル ID、Node ID、保存世代、鍵は各 PC 固有のものを保ちます。両側で `storeEpoch` を自分の `ownerEpoch` に合わせ、相手は 1 台だけ登録します。

| 端末   | `sendSimulatorSamples` | `receiveSimulatorSamples` |
| ------ | ---------------------- | ------------------------- |
| 取得側 | `true`                 | `false`                   |
| 受信側 | `false`                | `true`                    |

[共有・交換の設定例と入力形式](../../saika-node/venue-exchange.md#simulator-originals)も参照してください。

## 個人シミュレーションの時計

時計を使う場合は、`init` の後、初回起動前に個人用の `node.json` へ `spectatorClock` を追加します。`runId` は実施の UUID、`durationSeconds` は正の整数秒です。観測者の `observerKeyFile` と役員の `officialKeyFile` には別々の Ed25519 公開鍵を指定します。登録済みの設定と鍵は維持してください。

時計の原本は `saika.spectator-clock.v1` 形式で `solo.mjs submit` に渡します。報告の `statement` には対象の ID とミリ秒までの UTC 時刻 `occurredAt` を含めます。観測者が署名した開始記録 `OBSERVED_START` と、役員が署名した終了報告 `CONFIRMED_FINISH` を使います。終了報告の `openingDigest` は、保存した開始記録に合わせます。

個人シミュレーションの時計を使う場合は、同じ PC で Director に `--spectator-clock=/絶対パス/node.json` を指定して順位ボードを開きます。Node の時計台帳から実施 ID と開始時刻を読み取ります。残り時間がゼロになっても「Awaiting confirmation」と表示されます。担当者が署名した終了報告を Node が受理すると、ボードに「FINISHED」と表示されます。

```sh
node packages/saika-node/src/solo.mjs clock-run personal
node packages/saika-node/src/solo.mjs clock-editions personal
node packages/saika-node/src/solo.mjs next-meet personal next-personal
```

終了確定後、`next-meet` で新しい保存先を指定すると、大会・実施・工程の ID が新しくなります。新しい `node.json` を指定して順位ボードを開きます。元の保存先では `clock-run` で以前の ID と終了記録を確認できます。

進行中に規則の新版が届いたときは、Node の `solo.mjs clock-editions` で適用中の版と新版の審査結果を確認します。役員が次の大会への適用を承認すると、`next-meet` の `--edition` に承認済み原本のハッシュを指定できます。元の順位ボードは、それまでの規則の時間で表示を続けます。

模擬大会で個人の時間補填を記録するときは、事務局 Node の時計台帳を使います。`node packages/saika-node/src/exhibition-timing.mjs 台帳のパス` で全員の時計を同じ時刻で読み取れます。対象者の試行 ID と版を指定し、中断の原本を添えて裁定します。適用後は、保全された時間、補填、別の根拠による追加時間を参加者ごとに確認できます。

## 保存済みの得点で模擬大会を再生する

署名付きの計画と得点（`saika.score-replay.v1`）を使います。署名者の公開鍵は受け取った資料と別の経路で照合してください。会場には接続しません。`venue-a` はまだ存在しない専用の保存先です。

`plan.json` は UTF-8 の通常ファイルにし、空白や改行を含めて `256 KiB` 以内に収めます。`import` は計画の形式や署名を確認してから保存先を作ります。この検査で失敗したら、原本と照合したファイルで同じ保存先に再試行できます。

```sh
node packages/saika-node/src/score-replay.mjs import venue-a plan.json
node packages/saika-node/src/score-replay.mjs submit venue-a request.json
node packages/saika-node/src/score-replay.mjs view venue-a
```

`import` で計画を読み込んだら、`submit` で `CreateCell` の要求を送り、対象の区画を作ります。`view` は読み取り専用です。処理には [v3 のコマンド](../../saika-protocol/contracts/v3/openapi.yaml) と[再生専用の要求](../../saika-node/src/records/replay/score-replay-store.mjs)があります。

`submit` は 1 回に 1 件の要求を処理します。ファイル名を省くと標準入力を終端まで読みます。入力は複数行にわたっても構いません。ファイル、標準入力ともに、空白や改行を含む全体で `256 KiB` までです。`wire size limit` と表示されたら、送信する JSON のバイト数を確認してください。

`REPLAY_DATABASE_REQUIRED` と表示されたら、取り込み先に `score-replay.sqlite` があるか確認してください。`submit`・`view`・`serve` で空のデータベースが作られることはありません。

| 操作                                         | 確認すること                                                                                                         |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `CreateCell`                                 | 計画の区画を作成する。`planId` と `policyId` は資料と合わせる                                                        |
| `RequestStop`、`ClearStop`                   | 区画と会場の停止理由を `stops` で確認する。すべて解除しても自動では進まない                                          |
| `NextFrame`、`EndStep`、`AdvanceStep`        | 次の記録へ進む、現在の工程を終了する、次の工程に進む。`waitingFor` で裁定や通知待ちの案件を確認する                  |
| `PrepareStep`、`AuthorizeStep`、`ResumeStep` | 別ファイルの原票を確認し、審査を開始・再開する                                                                       |
| `FileCaseReview`、`FileScoreChange`          | 案件の審査や成績訂正を記録する。選考に関わる訂正では、閲覧前は選考を再確認し、閲覧後はそれまでの表示を保って審査する |
| `ContinueScoreReview`、`CreateResumptionRun` | 延期後の審査を継続する、または別の実施回を作る                                                                       |

`review` では、原票の採点区分と観測値、表示上の区分を照合します。`COUNTED` は採用、`EXCLUDED` は除外、`REVIEW` は要確認です。別ファイルの原票を使う場合に `sourcePresent` が `false` なら、保存先の `SOURCE_ID.json` と資料の `sheet` を照合してください。

### 複数会場の原票を確認する

外部の原票がある区画の審査には、対話式のターミナルを使います。1 会場だけでも開けます。

```sh
node packages/saika-node/src/score-replay-desk.mjs venue-a venue-b
```

1. `Tab` で会場を選び、`P` で原票と開始条件を確認する。
2. `S` を押し、確認画面の「Venue」「Cell」「Run」「Step」を照合する。
3. `Y` で確定する。取り消すには `Esc`、終了するには `Q` を押す。

一時停止中（`PAUSED`）も同じ手順で再開します。`P` を押してから 60 秒が経過する前に `Y` で確定してください。会場を切り替えたときや「Selection expired. Prepare this tab again.」が出たときは `P` からやり直します。

### コマンドで原票の確認と承認を続ける

連続して要求を処理する場合は `node packages/saika-node/src/score-replay.mjs serve venue-a` を実行します。`bootId` が表示された後、標準入力から 1 行に 1 件の JSON を渡します。

1 行の上限は改行を除いて `256 KiB` です。上限を超えた行や UTF-8 として読めない行には `INVALID_JSON` が返り、次の行から処理が続きます。このエラーで要求の ID は登録されません。入力を直して再送できます。

原票の準備と承認は同じセッションで行います。`submit` を別々に起動すると `bootId` が変わります。

`PrepareStep` の応答で `blockingConditions` が空であることを確認します。返された `readinessToken` を、初回は `AuthorizeStep`、停止後の再開時は `ResumeStep` に渡します。

有効期限 `validUntil` は `PrepareStep` の `expiresAt` と同じ時刻です。小数秒を含めて比較し、期限と同時かそれ以降の要求を拒否します。`REPLAY_PREVIEW_EXPIRED` が表示された場合や区画の版が変わった場合は、再度 `PrepareStep` で確認してください。

### 延期した模擬大会を翌日に続ける

延期した模擬大会の翌日分を照合する場合は、署名付きの延期資料を保存先に `CELL_ID.day.json` として置きます。継続の場合は元の実施回が残ります。別の実施回を設ける場合は、元の記録を延期扱いで残し、新しい予定を `dayReview` に表示します。

延期資料の `grant` には、[延期後の受付を再開する前の照合](./SCHEDULE.md#延期後の受付を再開する前に)で得た結果を使います。再開時点で担当者の権限が有効で、終了予定から少なくとも24時間後まで有効期間が続くことを確認してください。`coversWindow` が `false` の場合や `issues` に未解決の項目が残る場合は、一時停止を維持します。原因を解消して再確認し、署名し直した資料で再開してください。
