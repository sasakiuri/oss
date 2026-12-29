---
description: Lane と Director が使用する MQTT トピック、データ形式、コマンド、タイマーと切断時の動作を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# MQTT 連携仕様

[文書一覧](../INDEX.md)

Lane と Director の間で扱うメッセージ、状態遷移、失敗・再接続時の動作を説明します。接続手順は [導入と接続](../GETTING_STARTED.md)、操作条件の詳細は [Director MQTT 制御・運用](../director/MQTT_CONTROL.md) を参照してください。

## 通信の前提

[事務局の Node 同士の同期](../node/VENUES.md#ブローカーとトピック)は別の通信仕様を使います。

Director と各 Lane は同じブローカーへ接続します。内蔵ブローカーの既定ポートは TCP `1883` です。Lane ID と競技 ID は UUID で、射座番号や表示名とは別です。1 つの Lane が同時に参加する競技は 1 つです。Director は、参加 Lane が重複しない複数の競技を並行して管理できます。

メッセージは JSON で、通常は QoS 1 を使います。再配信に備え、受信側は識別子で重複を確認します。最新状態は Retain 付き、コマンド・ACK・着弾イベントは Retain なしで配信します。保持データの削除は空のペイロードで通知します。

| 管理する側 | データ                                                  |
| ---------- | ------------------------------------------------------- |
| Lane       | 機器状態、セッション、着弾、得点、Lane の進行・安全状態 |
| Director   | 競技全体の進行、参加 Lane、共通タイマー、大会成績、裁定 |
| ブローカー | 最後に発行された Retain メッセージ                      |

Lane は参加競技 ID を保存し、MQTT 接続状態とは別に画面へ公開します。画面は参加照会と変更通知を使い、参加中の進行ボタン・テンキー `1` / `2` / `3`・Target の競技種別選択を無効にします。メインプロセスも、画面からの進行操作と競技種別の選択を「Competition progress is controlled by Director」で拒否します。Director のコマンドには追加の制限を設けません。

ATHLETE の対象シリーズでは、参加中も Lane で Sighting / Match を選択できます。選択だけでは MQTT の着弾・進行・得点を発行しません。

Retain は全履歴の保管ではありません。競技終了時に消去する値もあるため、成績や証拠資料は [保存手順](../director/RESULTS.md#成績冊子と証拠資料を保存する) に従って別に残します。

## トピック

表の `{laneId}` と `{competitionId}` は実際の UUID に置き換えます。`{action}` はコマンド名です。

### 競技に依存しないトピック

以下は `saika/lane/{laneId}/` に続く名前です。

| 末尾                               | 発行元 → 受信側 | Retain | 内容                                     |
| ---------------------------------- | --------------- | ------ | ---------------------------------------- |
| `hardware/state`                   | Lane → Director | あり   | 装置の接続状態、版、対応機能             |
| `hardware/shot`                    | Lane → 購読者   | なし   | 競技 ID を含まない着弾データ             |
| `hardware/observation`             | Lane → Director | なし   | 競技情報を含まない観測資料               |
| `safety/state`                     | Lane → Director | あり   | 安全停止・解除、停止時のタイマー         |
| `range-officer/request`            | Lane → Director | あり   | 射場役員の呼び出し                       |
| `qualification-malfunction/signal` | Lane → Director | あり   | 予選での銃器故障申告                     |
| `est-complaint/signal`             | Lane → Director | あり   | 電子標的への申告                         |
| `command/{action}`                 | Director → Lane | なし   | 競技参加・離脱、時計検査、安全停止・解除 |
| `command/{action}/acknowledgement` | Lane → Director | なし   | 上記コマンドへの応答                     |

`hardware/shot` では、Saika が受信フレームから変換した座標・得点を配信します。

### 競技全体のトピック

以下は `saika/competition/{competitionId}/` に続く名前です。

| 末尾                                        | 発行元 → 受信側         | Retain | 内容                                       |
| ------------------------------------------- | ----------------------- | ------ | ------------------------------------------ |
| `state`                                     | Director → Lane・購読者 | あり   | 種別、参加 Lane、フェーズ、タイマー        |
| `cue`                                       | Director → Lane         | あり   | 進行上の号令・表示通知                     |
| `command/{action}`                          | Director → 参加 Lane    | なし   | 試射・本射開始、シリーズ進行、競技終了など |
| `command/{action}/acknowledgement/{laneId}` | Lane → Director         | なし   | 各 Lane の実行結果                         |

#### 決勝の号令と対象射座

`cue` は `CompetitionCuePayload`（`schemaVersion: 1`）を保持します。Director が発行した号令の表示用です。受信だけでは競技の進行状態は変わりません。

- `competitionId` を購読中の競技と照合する。対象は `targetLaneIds` にある Lane で、省略時は全参加 Lane。対象外の号令や空のペイロードを受け取ると表示を消す。
- `branch` は `MAIN` または `SHOOT_OFF`。`runId`、`iteration`、`stepId` と `cueId`、`confirmationEntryId` を使って Director の履歴と照合する。
- `actor` は `OFFICIAL`、`CRO`、`ANNOUNCER`。`kind` は `CHECK`、`COMMAND`、`ANNOUNCEMENT`、`DECLARATION` のいずれか。`text` と `ruleReference` が表示内容を示す。

安全 STOP を受けると表示中の号令を破棄します。解除後に保持された号令が再送された場合も、`publishedAt` が `clearedAt` より後であることを確認します。[Lane の表示と信号](./SPEC.md#決勝とシュートオフの号令)を参照してください。

### 競技内の Lane トピック

以下は `saika/competition/{competitionId}/lane/{laneId}/` に続く名前です。

| 末尾                               | 発行元 → 受信側 | Retain | 内容                                     |
| ---------------------------------- | --------------- | ------ | ---------------------------------------- |
| `state`                            | Lane → Director | あり   | セッション、ステージ、シリーズ、中断状態 |
| `assignment`                       | Lane → Director | あり   | 選手割当                                 |
| `score`                            | Lane → Director | あり   | 採点対象の射、シリーズ・ステージ合計     |
| `shot`                             | Lane → Director | なし   | 競技上の位置を含む着弾イベント           |
| `observation`                      | Lane → Director | なし   | 競技情報を含む観測資料                   |
| `timed-target/state`               | Lane → Director | あり   | 25m の信号、計時、次回 LOAD の下限       |
| `qualification-recovery/state`     | Lane → Director | あり   | 許可された復旧射の進行・完了状態         |
| `qualification-recovery/shot`      | Lane → Director | なし   | 通常の本射から分離した復旧射             |
| `shoot-off/shot`                   | Lane → Director | なし   | 同点決定戦の着弾                         |
| `command/{action}`                 | Director → Lane | なし   | 選手割当、リセット、中断・復旧、脱落など |
| `command/{action}/acknowledgement` | Lane → Director | なし   | 個別操作の実行結果                       |
| `query/{requestId}/request`        | 照会元 → Lane   | なし   | 状態・記録の照会                         |
| `query/{requestId}/response`       | Lane → 照会元   | なし   | 照会結果またはエラー                     |

## データの読み方

| 項目                                                          | 形式・意味                                                      |
| ------------------------------------------------------------- | --------------------------------------------------------------- |
| `laneId`、`competitionId`、`sessionId`、`shotId`、`commandId` | 対象を識別する UUID                                             |
| `stageIndex`、`seriesIndex`                                   | 0始まり。画面上の番号とは1だけ異なる                            |
| `shotNumberInSeries`                                          | シリーズ内の1始まりの射順                                       |
| `x`、`y`                                                      | 標的中心を原点とする mm 単位の座標。座標のないミスなどは `null` |
| `timestamp`                                                   | 着弾時刻。機器が報告した時刻か受信時刻かは記録の由来を確認      |
| `receivedAt`、`publishedAt`                                   | 受信時刻と発行時刻。再送時も元の着弾時刻とは区別                |
| 時刻文字列                                                    | UTC の ISO 8601形式。例：`2026-09-10T00:00:00.000Z`             |
| `*ScoreX10`、`*TotalX10`                                      | 得点を10倍した整数。`104` は10.4点                              |
| `acc`                                                         | `RING` は整数点、`DECIMAL` は小数点採点                         |

### 接続・進行・選手割当

`hardware/state` の `connection.status` は、標的接続中の `connected`、標的未接続の `disconnected`、Lane 不在の `offline` です。対応機能の `capabilities` には、通信版、Rule Pack の識別情報、計時測定、標的信号の連携状態などを含めます。機能報告の省略を、実機での対応確認と解釈しないでください。

競技の `state` は種別 ID、採点方式、参加 Lane 一覧と競技全体のフェーズを持ちます。`definitionBinding` で必須確認を指定する場合、Rule Pack の ID、スキーマ版、SHA-256の一致が必要です。保存した競技に再参加するときは、端末にインストールした定義と保存済みの定義の両方を照合します。

Lane の `state` はセッション ID、現在のステージ・シリーズ、記録済み射数を持ちます。`assignment.athlete` が `null` なら未割当です。割当済みの場合は選手 ID、番号、氏名と、必要に応じて団体・国名などを持ちます。

`assign-athlete` による割当・解除では、セッションを照会した後、保存の直前に参加状態と操作の可否を再確認します。照会中に同じ競技を離脱して再参加した場合や、予備射座への移動で操作が制限された場合は変更を保存しません。参加先と移動の進行を確認してから割当をやり直してください。

### 申告の状態と解除履歴を読む

`est-complaint/signal` と `qualification-malfunction/signal` は解除後の状態も保持します。再接続して受信したときは、`status` と `signalId` を併せて確認してください。

| 状態      | 申告 ID | 読み方                                                                                     |
| --------- | ------- | ------------------------------------------------------------------------------------------ |
| `ACTIVE`  | あり    | 申告中。状況（`context`）と申告日時（`signalledAt`）があり、解除者と解除日時は空           |
| `CLEARED` | あり    | 解除済み。申告時の状況と日時に加えて、解除者（`clearedBy`）と解除日時（`clearedAt`）を保持 |
| `CLEARED` | `null`  | 申告履歴なし。申告の状況や日時、解除情報は空                                               |

電子標的への申告では、ID があれば解除後も申告の種類（`issue`）が必要です。[申告の検証条件](../../saika-protocol/src/SignalContext.ts)と[電子標的の項目](../../saika-protocol/src/EstComplaintSignal.ts)を参照してください。

射場役員の呼び出し（`range-officer/request`）でも、`CLEARED` は解除済みと履歴なしの両方を表します。`requestId` があれば、呼び出しの種類（`category`）と日時（`requestedAt`）が解除後も残ります。`requestId` が `null` なら履歴はありません。[呼び出しの検証条件](../../saika-protocol/src/RangeOfficerRequest.ts)を参照してください。

どの通知でも、解除履歴には解除者の名前と解除日時が必要です。名前が空白だけの通知や、解除日時が申告・呼び出しより前の通知は受け付けません。再送時の `publishedAt` と、申告・呼び出し・解除の日時は別々に確認してください。

時限標的で通常の本射プログラムを実行中に銃器故障や電子標的の不具合を申告すると、Lane は申告に本射の区分を記録します。電子標的の不具合を申告した場合、同じシリーズに本射の記録があれば、直近の 1 発の情報を添えます。予選で、そのステージに欠射の申告手順が定められていれば、手順も添えます。

### 着弾と得点

着弾には、装置点の `deviceScoreX10`、座標からの計算点の `calculatedScoreX10`、採用点の `effectiveScoreX10` を区別して持たせます。`rawScoreX10` は採用点を表す互換用の項目です。旧版の Lane が送る `rawScoreX10` だけの採用点も受け付けます。両方の項目がある場合は、値の一致が必要です。

競技の `shot` にはステージ・シリーズ、採点対象の `scored`、再送の `isReplay` なども含めます。`isRecorded` は `mode: MATCH` かつ `scored: true` のときだけ `true` です。Director は採用点や記録区分に矛盾がある着弾を受け付けず、同じ射の正しい再送を処理できます。

ステージとシリーズは記録時の競技配置を保存して使います。画面上の10発区切りや、後から進んだ競技状態からは推定しません。旧履歴は記録時の配置を確認できるものだけ配信します。確認できない場合は配信失敗をログに残し、元の履歴を保持します。座標のない射撃は、再配信時も `x`、`y` を `null` とします。

`score` は採点対象の射をシリーズ・ステージ単位でまとめた最新値です。整数点採点でも10倍表現を使い、各射は10の倍数になります。25m 決勝のヒット数では、ヒットを `10`、ミスを `0` として集計し、元の得点を `sourceShotsX10` などに残します。射数・各階層の合計・採点方式が矛盾するデータは、得点スキーマの検査で拒否します。

射数と合計点は同じ本射履歴から集計し、姿勢変更中や中断復旧で許可された試射を含めません。

本射ステージの ATHLETE シリーズ内の試射も、既存の `mode: SIGHTING`、`scored: true`、`isRecorded: false` で配信します。Lane のフェーズは MATCH を維持し、保持する本射得点と射数は増えません。試射の着弾形式は変わりません。最初の本射以降は Sighting を選べず、装置の Sighting 報告も Match として扱います。

標的モードの切り替え忘れによる無効弾は、競技内の Lane トピック `observation` に `outcome: NULLIFIED_POSITION_EXTRA` として配信されます。`detail` には規則と前の姿勢の説明が含まれます。無効弾は `hardware/shot`、競技の `shot`、`score` には含まれず、射順も付きません。自動では減点されません。

Sighting へのリセット後に届く着弾は試射として配信されます。観測資料の `reportedMode` には、受信時のモードが記録されます。無効弾があるシリーズの履歴に限り、この値が「Reported mode」として表示されます。MT201 ではフレームの値が使われます。ほかのアダプターでは Lane の指示値が使われるため、装置状態の証拠にはなりません。Director での確認と公開保留については [成績ガイド](../director/RESULTS.md#結果を確認して公表する) を参照してください。

無効弾の資料は移動元 Lane の送信待ち記録に残り、予備射座への移動には含めません。移動元の再接続で配信しますが、再接続しなければ Director には届きません。移動先の Lane 履歴にも表示されません。

競技終了（`finish-competition`）と決勝の退場（`retire-finalist`）には次の発行手順が共通します。Lane は最終状態の `state` と得点の `score` を Retain 付きで発行します。どちらにも指示の ID（`finalSnapshotCommandId`）が付きます。両方の発行を完了してから `done` を返します。

`Final competition state snapshot was not published` は最終状態を発行できなかったことを示します。`Final score snapshot was not published` は得点を発行できなかったことを示します。接続、対象の競技・セッションと Lane の復元状態を確認してください。完了応答後に組がそろわない場合は、[Director での照合と再試行](../director/MQTT_CONTROL.md#最終得点の照合と再試行)に従います。

`score` には元の選手割当を示す `sourceAssignment` も付きます。

- 空のセッションに初めて選手を登録した場合は、参加者 ID、割当時刻、開始時刻と `registeredSessionId` を記録する
- 元の登録がなく、現在の選手の割当がセッション開始より前なら、`registeredSessionId` を省いて割当情報を送る
- 選手の交代や割当解除などで元の対応を確認できない場合は `null` を送る

Director での照合方法は[大会成績の保存条件](../director/MQTT_CONTROL.md#大会成績の保存条件)を参照してください。

## コマンドと応答

Director が送るコマンドには、`commandId`、発行主体の `issuerId`、表示用の `issuedBy`、`issuedAt` を含めます。互換用スキーマでは `issuerId` を省略できますが、受理の可否は Lane の認可設定にも依存します。

Director は空の `issuedBy` を送信しません。Lane の互換用スキーマは空文字も受理しますが、表示名の検査と送信者の認可は別に行います。

| ACK の `status` | 意味                                                         |
| --------------- | ------------------------------------------------------------ |
| `executing`     | 実行要求を受け付けた。完了応答を待つ                         |
| `done`          | Lane が処理を終えた。状態の変化は配信データで確認する        |
| `error`         | 操作が拒否・失敗した。`error.code` と `error.message` を確認 |

ACK は `commandId`、`laneId`、`acknowledgedAt` で操作と対象を特定します。警告は `warning`、追加結果は `data` に入ります。Director の待機時間は既定で 10 秒です。`timeout` は Director の表示状態です。Lane の ACK には含みません。応答の消失に備え、タイムアウト後は Lane の状態を確認します。

例えば安全 STOP 中や中断中の `timer-expired` は、時計を進めずに `done` を返します。ブローカーによる QoS 1 の受領確認と、Lane が操作に対して返す ACK も区別してください。

`activate-safety-stop` と `stop-shoot-off` は、検証と認可を通ると `executing` の送信完了を待たずに Lane 側の停止処理を始めます。最終応答の `done` または `error` は `executing` の送信処理が終わってから返します。解除の `clear-safety-stop` など、ほかの操作では `executing` の送信処理を待ってから実行に進みます。

`executing` の送信中に MQTT クライアントか Lane ID が変わると、送信完了を待っていた操作は実行されません。上記 2 つの停止指示は処理を続けます。いずれも切り替え先には最終応答を送りません。応答が来ない場合は、再試行の前に Lane の画面で停止や操作の結果を確認してください。

競技からの離脱や切断で購読が終了すると、旧購読で受けた競技別コマンドのうち、実行待ちの操作は中止されます。同じ競技に再参加した場合も、完了した操作は元に戻りません。競技への参加に依存しない安全 STOP は引き続き使用できます。

同じ Lane プロセスでは、受け付けたコマンドの `commandId` が 5 分間保持されます。受け付けてからの経過時間を使うため、PC の時計を合わせても保持期間は変わりません。重複したコマンドは実行されず、ACK も再送されません。ただし、`activate-safety-stop` が `STOP_REQUEST_UNRECORDED` で失敗した場合は、同じ ID で再試行できます。

別の ID で再試行した場合も、Lane の現在の状態が検査されます。ブロードキャストは、対象の全 Lane から `done` が返された場合に成功します。一部が失敗した場合は、未完了の対象を確認して再試行します。

### 送信先別のコマンド一覧

[トピック](#トピック) の `command/{action}` に指定する名前です。同じ競技の指示でも、競技全体と個別の Lane で送信先が異なります。競技全体への送信でも、`targetLaneIds` を使う操作では対象の Lane を指定できます。

| 送信先        | `action`                                                                           | 用途                                                                            |
| ------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Lane          | `join-competition`、`leave-competition`                                            | 競技 ID を指定して参加・離脱                                                    |
| Lane          | `probe-clock`                                                                      | 時計差の測定                                                                    |
| Lane          | `activate-safety-stop`、`clear-safety-stop`                                        | 安全停止・解除。解除だけではタイマーは再開しない                                |
| 競技全体      | `start-sighting`、`end-sighting`、`start-match`                                    | 試射の開始・終了と本射開始                                                      |
| 競技全体      | `advance-series`、`finish-competition`                                             | シリーズ進行と競技終了                                                          |
| 競技全体      | `timer-started`、`timer-expired`                                                   | ステージ・シリーズの計時開始と満了                                              |
| 競技全体      | `start-timed-target`、`cancel-timed-target`                                        | 25m の標的時間制御を開始・中止。物理信号装置の動作確認は別途必要                |
| 競技全体      | `record-timed-target-unload`                                                       | 役員が確認した UNLOAD の時刻と対象を記録                                        |
| 競技全体      | `start-shoot-off`、`stop-shoot-off`                                                | 対象・反復を指定し、本射と別に同点決定戦を実施                                  |
| 競技内の Lane | `assign-athlete`、`reset-session`                                                  | 選手の割当・解除と記録のリセット                                                |
| 競技内の Lane | `pause-timer`、`resume-timer`、`resume-match`                                      | 中断 ID を指定して停止・計時再開・本射復帰                                      |
| 競技内の Lane | `reserve-lane-transfer`                                                            | [予備射座への移動](../director/MQTT_CONTROL.md#予備射座への移動) の各工程を実行 |
| 競技内の Lane | `start-malfunction-firing`、`read-malfunction-firing`、`cancel-malfunction-firing` | 銃器故障に伴う射撃の開始・照会・中止                                            |
| 競技内の Lane | `start-qualification-recovery`、`cancel-qualification-recovery`                    | 許可された追加試射・再射・補射の開始・中止                                      |
| 競技内の Lane | `apply-qualification-recovery`、`settle-qualification-recovery`                    | 復旧射の得点を反映、または全弾記録済みのシリーズの維持を確定                    |
| 競技内の Lane | `retire-finalist`                                                                  | 順位判断を記録した選手の最終状態を確定                                          |

### 競技への参加から終了まで

1. Director が競技の `state` を Retain 付きで発行する。
2. 各 Lane へ `join-competition` を送り、種別・互換性を検査する。
3. `done` で参加を確定する。応答待ちの Lane は `pendingJoinLaneIds` に残す。
4. 選手割当後、`start-sighting`、`end-sighting`、`start-match` で進める。
5. 必要なシリーズを進め、`finish-competition` で終了する。
6. 最終スコアと大会の保存先を確認して成績を保存し、Lane を離脱させて保持データを消去する。

Lane は `join-competition` と `leave-competition` を受け取った順に処理します。保存した参加先を復元している間の指示も順番に処理します。待っている間に購読や MQTT クライアント、Lane ID が変わった指示は実行されません。安全 STOP と時計差の測定（`probe-clock`）は参加・離脱の完了を待ちません。

Lane は参加・離脱の成功時と、再接続時に参加先を復元できず解除した際に、画面へ変更を通知します。切断だけでは参加状態を解除しません。

参加先の保存に失敗した場合は、その競技の購読を解除します。保存先を確認し、新しい `commandId` で参加をやり直します。

`leave-competition` では、保持データの消去と購読解除が済んだ後、参加先とその競技の選手割当を一度の書き込みで解除します。消去・購読解除・保存のいずれかに失敗すると、参加先と選手割当が残り、`error` が返ります。参加中の表示だけでは競技の指示を受け取れると判断できません。

同じ競技に `join-competition` を送り直すと、離脱の途中で止まった購読を復元してから `done` を返します。参加先が変わらないため、画面への変更通知はありません。

参加未確定の Lane がある間は、試射を開始できません。通常の参加・離脱・選手割当は競技開始前に行います。一部の Lane だけ試射開始に失敗した場合は、未開始の対象と元の開始時刻を保持して再試行します。保存先の不整合、資料保全、未完了の中断、離脱失敗がある場合は、記録を残して終了処理を止めます。再試行する操作は [終了と成績保存](../director/MQTT_CONTROL.md#終了と成績保存) で確認してください。

### 外部に公開するフェーズ

| 競技全体の `phase`  | 意味                                             |
| ------------------- | ------------------------------------------------ |
| `NOT_STARTED`       | 作成済み、試射開始前                             |
| `SIGHTING`          | 試射進行中。未開始の Lane が残る場合は別途記録   |
| `SIGHTING_COMPLETE` | 試射終了、本射開始待ち                           |
| `MATCH`             | 本射進行中                                       |
| `MATCH_COMPLETE`    | 競技終了。成績保存や保持データ消去の完了とは区別 |

Lane の `phase` には、通信仕様上、次の値を指定できます。

| 値                  | 意味                   |
| ------------------- | ---------------------- |
| `OFFLINE`           | Lane 不在              |
| `READY`             | 開始前の待機           |
| `SIGHTING`          | 試射中                 |
| `SIGHTING_COMPLETE` | 試射終了、本射開始待ち |
| `MATCH`             | 本射中                 |
| `SERIES_COMPLETE`   | シリーズ完了           |
| `STAGE_COMPLETE`    | ステージ完了           |
| `FINISHED`          | Lane の競技終了        |

Lane から配信される `state` では、試射のシリーズが終わったときも `phase` は `SERIES_COMPLETE` です。`awaitingSeriesStart: true` は、次のシリーズまたはステージの開始待ちを示します。

競技全体の状態と各 Lane の進行状態は一致しない場合があります。中断、安全停止、復旧射の状態は、通常のフェーズとは別に保持されます。

Lane は試射・本射の開始前に、安全停止がかかっていないか確認します。競技の読み込み中や本射ステージへの移行中に安全停止がかかった場合も、射撃を開始しません。

### 25m・決勝・中断

[時限標的の信号と記録時間](./SPEC.md#時限標的の信号と記録時間)に従い、状態は `timed-target/state` に配信されます。状態の再取得中に計時が完了しても、完了通知が古い状態で上書きされることはありません。

25m で完了済みの開始指示を再受信しても、現在のプログラムの進行は止まりません。

1 台の Lane で同時に実行できる時限標的のプログラムは 1 つです。別の競技に切り替えても、前のプログラムが進行中なら新たな開始指示は拒否されます。現在の `sequenceId` と信号を確認し、役員の指示に従って完了または取り消しを確認してから次を開始してください。

別の競技のプログラムを開始した後に、古い `sequenceId` で UNLOAD を指示しても拒否されます。旧競技の状態照会や開始指示の再送で、古い未完了の記録が再び着弾を受け付けることはありません。

各コマンドの入力と、通常操作・例外操作の区別は [コマンド契約](../../saika-protocol/src/commands.ts) を参照してください。役員の判断記録だけで Lane を動かすことはできません。実行操作だけで結果の公式公表にもなりません。

#### シュートオフの開始と再試行

`stop-shoot-off` が受理されると、同じ競技・`runId`・`iteration` で先に受け付けた開始指示のうち、開始待ちのものが取り消されます。`executing` の送信中や開始時刻を待っている指示も対象です。`Shoot-off stopped before the scheduled start` と表示されたら、停止指示と各 Lane の状態を確認してください。

停止後、同じ回をやり直すには新しい `commandId` で `start-shoot-off` を指示します。先の停止指示が同じ ID で重複排除の期間内に再配信されても、やり直しは取り消されません。

時限標的を使わない決勝の `start-shoot-off` で開始時刻を待った場合は、同じセッション、ステージ、シリーズで `SERIES_COMPLETE` のままかを再確認します。次のシリーズに進んだ場合、古い指示でシュートオフは始まりません。

時限標的では、`SHOOT_OFF` 用プログラムの規定射数と `shotsPerLane` が一致することを確認します。逐次実施（`SEQUENTIAL`）では `targetLaneIds` の順に LOAD の予定時刻がずれます。対象の一覧にない Lane では開始できません。

独立したシュートオフの着弾は、試射扱いで保存するときに `runId` と `iteration` を記録します。競技 ID と両方の値が進行中の回に一致し、指定時間内の着弾である場合だけ専用の資料として送ります。通常の試射・本射や復旧射は含めません。

シュートオフの着弾は、通常の着弾イベントや再接続後に送り直す着弾履歴には含まれません。送信待ちの記録から射数を復元するときも、競技 ID を照合します。

同じ競技・`runId`・`iteration` の記録がある場合、再試行でも着弾 ID を引き継ぎます。最初の着弾から完了までの間、射数と時限標的のプログラムは変更できません。変更した指示は LOAD の前に拒否されます。完了済み（`COMPLETE`）なら時限標的は再開せず、追加の着弾を受け付けません。

#### 復旧射の準備中に安全状態が変わったとき

`start-malfunction-firing` と `start-qualification-recovery` は、準備後にも開始条件を確認します。対象は Lane の起動完了と競技への参加、安全停止と予備射座への移動の有無です。準備中に安全 STOP や射座移動が始まった場合は、開始を拒否します。離脱して同じ競技に再参加した場合も、離脱前の指示では開始できません。

予選復旧射の開始を保存した直後に安全停止した場合は、時限標的を起動せず `CANCELLED` を記録します。開始記録だけで射撃可能と判断せず、`qualification-recovery/state` と時限標的の信号、役員の指示を確認してください。

#### 時限標的の状態と次の切替時刻

[共通の状態定義](../../saika-protocol/src/TimedTargetState.ts)により IPC と MQTT の両方で、信号、記録の可否、標的の露出番号と次の切替時刻を照合します。MQTT の `timed-target/state` には `schemaVersion: 1`、`laneId`、`enforcementMode`、`publishedAt` も含まれます。

| `phase`                 | `signal` | `shotWindowOpen` | `nextTransitionAt`   |
| ----------------------- | -------- | ---------------- | -------------------- |
| `ARMED`                 | `RED`    | `false`          | `loadAt`             |
| `LOAD`                  | `RED`    | `false`          | `attentionAt`        |
| `ATTENTION`             | `RED`    | `false`          | 最初の緑信号の開始   |
| `FIRING`                | `GREEN`  | `true`           | 赤信号への切替       |
| `AFTER_TIME`            | `RED`    | `true`           | 記録の猶予時間の終了 |
| `BETWEEN_EXPOSURES`     | `RED`    | `false`          | 次の緑信号の開始     |
| `COMPLETE`、`CANCELLED` | `RED`    | `false`          | `null`               |

`AFTER_TIME` は、信号が赤に変わった後も標的が着弾を記録する時間です。射撃の許可時間は延びません。記録時間内だけ `exposureIndex` が 0 以上 `exposureCount` 未満の整数になります。時間外は `null` で、`acceptedShotsInExposure` は 0 です。

`loadAt` は `attentionAt` 以前、`attentionAt` は `completesAt` より前です。`ATTENTION` から最後の記録時間までは、次の切替が `attentionAt` より後かつ `completesAt` 以前になります。矛盾する状態は受理されません。表示が「Awaiting current signal」の間は、通信状態と実際の信号を確認してください。

### 25m 予選の号令間隔

P25、CFP、STDP の予選では、役員が実際の UNLOAD の時刻と担当者を Director に記録してください。ISSF 規則 8.7.6.4(d) と 8.7.6.5(g) では、次の LOAD までに 1 分以上の間隔が必要です。

Lane の環境変数 `SAIKA_COMMAND_PAUSE_ENFORCEMENT` で確認方法を選べます。既定の `ADVISORY` では間隔だけが表示されます。`REQUIRED` では記録と間隔の確認が必須です。`DISABLED` では号令間隔は確認されません。英字の大文字と小文字は区別されず、前後の空白は無視されます。未設定なら既定値が使われます。空欄や他の値を明示すると Lane は起動できません。

UNLOAD を記録できるのは、対象の競技の最新のシリーズが完了した後か、取り消された後です。号令時刻は完了・取り消しの時刻以降で、Lane の現在時刻より先なら 5 秒以内に限ります。複数の記録があれば、もっとも遅い号令時刻が基準です。

どの設定でも、プログラムが定める最小待機時間を確保します。シリーズを取り消した場合は、その時刻から待機時間を数えます。`REQUIRED` ではこの待機時間と、記録した UNLOAD から必要な間隔の両方を満たすまで次の LOAD を開始できません。

## 時刻とタイマー

各端末の残り時間は、`timerStartAt` と `timerDurationSeconds` が示す共通の終了予定時刻から計算されます。開始時刻は、既定では Director からの指示の送信時刻の 3 秒後に設定されます。開始指示の受信が遅れた場合、指定された開始時刻からの経過分が差し引かれます。同じ開始時刻と持ち時間で再試行しても、経過分が二重に差し引かれることはありません。Saika では PC の時計は同期されないため、運用前に各端末の時計を合わせてください。

開始待ちの間に端末の時計が戻ると、Lane は待機後に指定時刻を再確認し、まだ到達していなければ再び待ちます。長時間の予約や時限標的の切り替えは、[待機時間の上限](../../saika-lane/src/main/shared-infra/timeoutDelay.ts) ごとに時刻を確認します。新しい開始時刻が不正な場合は、実行中のタイマーを維持します。

安全 STOP を解除しても、停止前の開始予約は復活しません。安全 STOP で制限される指示は、受領後から開始までに停止と解除が済んだ場合も無効です。`LANE_TIMER_RUN_BLOCKED` が返った場合は、停止の履歴と中断記録を確認します。安全を確認し、解除後の再開条件を満たしてから、新しい指示を出してください。

試射・本射にタイマーを指定した場合は、計時を開始する直前まで競技への参加と開始条件を確認します。中断中に制限される開始指示では、受け付けた後にも中断の有無、ID、状態を確認します。開始待ちの間に中断が発生したり状態が変わったりすると、Lane は `MQTT_LANE_INTERRUPTED` を返します。中断状況と残り時間を確認してから、必要な再開操作を行ってください。

開始指示を受けてから開始時刻を待つ間に競技の購読を解除すると、その指示は取り消されます。受領の応答を送信中に解除し、同じ競技に再参加した場合も同様です。タイマーの開始・再開の予約は、指定時刻に購読の終了が確認されると拒否されます。中断からの再開を取り消した場合は、再開待ちの記録を確認してください。

### 中断からの再開が拒否されたとき

`resume-timer` と `resume-match` は再開処理の途中でも中断記録を確認します。同じ中断 ID でも許可された時間などが変われば、古い指示で新しい記録を上書きしません。`LANE_TIMER_RUN_BLOCKED` の場合は、現在の中断記録と再開条件を確認してください。

`resume-timer` で終了予定時刻を保存できなければ、再開待ち（`RESUME_PENDING`）のままです。保存先を確認し、同じ中断の記録が残っていれば再試行できます。

`resume-timer` の処理中に別の `commandId` で同じ中断の再開を指示した場合、Lane は許可の内容を比較します。再開時刻・残り秒数・無制限の追加試射の可否がすべて同じなら、時計の再開は 1 回です。再試行の指示も結果を待ち、参加状態と中断記録を再確認します。失敗後も再開待ちなら再試行できます。待機中に異なる許可を受け付けた場合は、新しい許可が優先されます。

`resume-match` では、追加試射から本射へ戻す直前にも参加状態、安全 STOP、予備射座への移動を確認します。途中で条件を満たさなくなると、試射の許可（`SIGHTING`）を本射の許可に変更しません。役員が安全と現在の許可を確認し、同じ案件のままなら中断 ID を変えずに再試行します。

同じ中断で本射への切り替えが進行中に、別の `commandId` で `resume-match` を再試行すると、Lane は先の切り替えの結果を待ちます。記録がすでに `RUNNING_MATCH` でも、その時点では成功を返しません。切り替え後は再試行の指示についても安全と中断記録を確認します。

切り替えに失敗すると、待っていた指示も失敗します。後続の中断やシリーズ完了などで記録が変わっていなければ、試射の許可に戻ります。

タイマーの再開処理が完了するまでに許可された時間が尽きると、Lane はエラーの ACK を返します。このとき削除するのは、対象の再開待ちの記録だけです。新たな中断に置き換わっていれば、その記録は残ります。

### 端末間の時計差を検査する

Director は `probe-clock` の往復から時計差と不確かさを検査します。既定の設定は次のとおりです。

| 項目               | 既定値     |
| ------------------ | ---------- |
| 運用モード         | `ADVISORY` |
| 時計差の絶対値上限 | 250 ms     |
| 不確かさの上限     | 100 ms     |
| 測定値の有効期間   | 300秒      |

`REQUIRED` では良好かつ有効な測定がない場合、時刻を使う操作を許可しません。これらは Saika の運用設定で、競技規則上の許容誤差を保証する値ではありません。Lane も対象となる開始コマンドの `issuedAt` を検査し、5秒を超える差には警告、30秒を超える差には `MQTT_CLOCK_OUT_OF_SYNC` を返します。

操作を配信する前に `pendingTimer` を保持し、成功後に `activeTimer` へ確定します。応答後の保存に失敗しても、再試行は元の時刻と持ち時間を使います。満了済みのタイマーは、Director の復帰時に同じ満了時刻で通知します。

## 切断・再接続とデータの保持

接続状態の照会中に新しい状態の通知が届いた場合は、通知の内容を表示します。先に始めた照会が後から失敗しても、表示中の接続状態やエラーは変わりません。

### 自動接続と手動接続

`enabled` と `autoConnect` がともに有効なら、Lane は保存した競技の復元後（`READY`）に自動接続します。同じ入力で「Connect」を押した場合は、進行中の接続処理を共有します。接続先・別名・自動接続の設定が異なる場合は、先の試行が終わってから新しい入力で接続します。初回の再送に失敗したら、MQTT 設定でエラーを確認し、「Connect」で再試行します。

### Lane の MQTT 操作がタイムアウトしたとき

Lane の接続、発行、購読、購読解除はそれぞれ既定で 10 秒まで応答を待ちます。Director がコマンドの [ACK](#コマンドと応答) を待つ時間とは別です。

| エラーの例                                            | 対象                                                                       |
| ----------------------------------------------------- | -------------------------------------------------------------------------- |
| `MQTT_PUBLISH_FAILED`                                 | 発行。該当トピックとブローカーの応答を確認する                             |
| `MQTT connection changed during retained publication` | 保持データの発行中に接続が入れ替わった。現在の接続先と両側の表示を確認する |
| `MQTT_SUBSCRIBE_FAILED`                               | 購読。接続先と購読権限を確認する                                           |
| `MQTT unsubscribe timed out after 10000ms`            | 購読解除。再接続後に参加先を確認する                                       |

タイムアウト後に応答が届くこともあります。送信中のメッセージが残ったまま切断すると、Lane は応答を待たずに接続を閉じます。再試行前に Director と Lane の状態を照合してください。

Lane は、発行待ちの得点・競技状態・時限標的の信号・予選復旧射の状態を別の MQTT クライアントに引き継ぎません。これらの削除も同じ扱いです。接続先の URL が同じでも、クライアントが入れ替わると旧接続の応答で発行完了とは判定しません。同じクライアントによる自動再接続では、この切り替えは起こりません。

### 「Disconnect」でエラーが出たとき

Lane はハートビートを止め、`offline` の発行、購読解除、手動切断の記録と接続の終了を順に試みます。途中で失敗しても後続の処理を続け、最初のエラーを通知します。`offline` を発行できなければ、ブローカーが Will を配信できるように接続を強制終了します。

切断のエラーが出た場合も、Lane の接続状態と Director 側の表示を確認してください。再接続したら、[再送の対象](#再接続と通常着弾の再送)に当たる着弾が届いているか、射数と得点を照合します。

### 復元エラー中にできること

`ERROR` では自動接続しません。「Saved run needs attention」から手動接続したときの動作は次のとおりです。

| 対象                                                 | 動作                                                                                           |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 機器・安全状態                                       | 発行する                                                                                       |
| 競技状態・得点・選手割当・現在のセッションの通常着弾 | 再発行を保留する                                                                               |
| 保存済みの観測資料・予選復旧射・シュートオフ着弾     | 送信待ちの記録から配送を続ける                                                                 |
| 離脱・安全 STOP と解除・時計検査                     | `leave-competition`、`activate-safety-stop`、`clear-safety-stop`、`probe-clock` を受け付ける   |
| 参加・競技別の操作                                   | `join-competition` や `finish-competition` などは実行せず、復元未完了を示す `error` ACK を返す |

参加先と進行中の競技の ID が異なる場合も復元エラーになります。接続時の検査で古い参加状態が解除されるか、Director から離脱させた後、Lane で「Retry」を押します。進行中の別競技への付け替えはできません。

保存競技を終える「Finish saved run」と、読めない記録を退避する「Set aside saved run」の条件は [Lane の起動と準備](./README.md#起動と準備) を参照してください。`READY` に戻ると保存状態を再送し、すでに接続中の場合も再開状態を照合します。

### 参加中の Lane を再起動したとき

通常時計は、次のシリーズを開始できる待機中も含めて `PAUSED` になります。新しい中断案件の `pause-timer` でこの停止を引き継ぐと、Lane は保存した残り時間を返します。それまでは `resume-timer` と `resume-match` を拒否します。

- 既存の `PAUSED`・`RESUME_PENDING` 案件は同じ ID で継続する。
- 最終シリーズ完了後は Lane 自身が作った再起動時の停止だけを解除し、新しい案件を作らず Director の満了・終了を待つ。
- 再開後に同じステージで `advance-series` を受けると、時計を引き継ぐ。

時計の停止だけでは着弾を隔離しません。安全 STOP は独立して着弾を隔離します。[中断の記録と再開](../director/OPERATIONS.md#中断の記録と再開) も確認してください。

### 再接続と通常着弾の再送

| 事象                   | 観測できる動作・制約                                                           |
| ---------------------- | ------------------------------------------------------------------------------ |
| 標的の切断             | `disconnected` を発行。競技タイマーは継続                                      |
| Lane の異常切断        | ブローカーが Will の `offline` を配信                                          |
| ハートビートの停止     | Lane は 60 秒間隔で発行。Director は最終発行から 150 秒以上で `offline` と扱う |
| MQTT の一時切断        | Lane はローカル記録を継続し、再接続後に最新状態と切断中の着弾を再発行          |
| Director の再起動      | ブローカーの Retain から競技とタイマーを復元。内蔵ブローカーも同時に再起動する |
| 外部ブローカーの再起動 | Retain 復元にはブローカー側の永続化設定が必要                                  |

内蔵ブローカーの Retain は Director のデータベースに保存します。[保持件数と容量の上限](../director/MQTT_CONTROL.md#内蔵ブローカーの保持データの上限)があります。MQTT の復旧だけでは、故障中に装置が検出できなかった着弾や、保存されなかったデータを回復できません。また、Director が不在の間は新しい遠隔指示を受けられないため、競技を無条件に継続できるとは限りません。

Lane は通常着弾を記録すると、競技とセッションを読み込んで `shot` を発行します。読み込み中に MQTT クライアントか Lane ID が変わると、その射の即時通知（`isReplay: false`）を取りやめます。

再接続時の再送は、進行中の競技の現在のセッションが対象です。再送範囲は接続の経緯で変わります。

| 接続の経緯                                  | 通常着弾の再送範囲                                                                                                               |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Lane のプロセスを起動後、初めて接続         | 保存済みの全射。過去のセッションは含めない                                                                                       |
| 一時切断からの自動復旧                      | 切断した時刻以降に受信した射。再送が中断した場合は最初の切断までさかのぼる                                                       |
| 同じプロセスで「Disconnect」後に「Connect」 | 切断前後でブローカー URL・Lane ID・競技 ID・セッション ID がすべて一致する場合のみ再送。切断時に対象を確認できなければ再送しない |

起動時の復元が終わる前に「Disconnect」を押すと、Lane は再送対象のセッションを確認できません。同じブローカーに接続し直しても、起動時に再送する予定だった着弾は送りません。復元後に再発行される得点・選手割当と、Director に届いた個々の着弾を照合してください。

1. Lane は機器・安全状態を発行する。復元完了後、呼び出しや申告、競技状態、得点などを再発行してから選手割当を発行する。
2. Lane の受信時刻 `receivedAt` が対象期間の開始時刻以降の着弾を選び、元の `timestamp` の昇順に送る。`shotId` と `timestamp` を維持し、`isReplay: true` を付ける。
3. 再送完了の目印として、競技内の Lane の `state` をもう一度発行する。

再送中に再び切断した場合は、次の接続で未完了の期間を含めて再送します。古い接続の QoS 1 の応答が遅れて届いても、新しい接続の再送を重ねて開始したり、未送信分を消したりしません。Director は同じ `shotId` を重複計上しません。

復元後に自動再送が失敗し、手動で切断した場合も、同じ対象なら最初の切断時刻を引き継ぎます。自動再接続中に「Connect」で接続先を変更すると、元の接続を終了します。別のブローカーには切断中の着弾を再送しません。

[予備射座への移動](../director/MQTT_CONTROL.md#予備射座への移動)では、移動先を有効にする `ACTIVATE_TARGET` の処理中に、引き継いだ通常着弾を再送します。競技やセッションの記録を特定できない場合、再送中に切断や Lane ID の変更があった場合は処理を中止します。移動先の接続と参加状態を照合してから、同じ申請で移動を再試行してください。

同点決定戦の着弾と予選復旧射は、それぞれの送信待ち記録から専用トピックへ配信します。通常送信・再送ともに、競技の `shot` には含めません。

同点決定戦の着弾、予選復旧射、着弾の観測資料は、送信待ちの種類ごとに記録を追加した順に取り出します。端末の時計が戻ってもこの順序は変わりません。別のトピックを含めた着信順から射順を判断せず、各記録の識別子と競技の進行を照合してください。

[再送処理](../../saika-lane/src/main/modules/mqtt/application/RetainPublisher.ts) と [再接続のテスト](../../saika-lane/tests/unit/modules/mqtt/application/RetainPublisher.test.ts) で条件を確認できます。

## 記録の照会

競技内の Lane の `query/{requestId}/response` を先に購読します。次に `query/{requestId}/request` へ JSON を送ります。本文の `requestId` にはトピックと同じ UUID を使います。Lane はトピック側の ID で応答します。

```json
{ "requestId": "00000000-0000-4000-8000-000000000001", "method": "get-competition-state", "params": {} }
```

| `method`                | 主な `params`    | 結果                     |
| ----------------------- | ---------------- | ------------------------ |
| `get-shot-list`         | `sessionId`      | 指定セッションの着弾履歴 |
| `get-score`             | `sessionId`      | 指定セッションの得点     |
| `get-competition-state` | 空のオブジェクト | 競技状態                 |

`get-shot-list` では記録された着弾が `shots`、無効弾が `nullifiedExtras` に分けて返されます。`stageIndex`、`seriesIndex`、`matchOnly` は入力できますが、Lane は `sessionId` だけで照会します。必要に応じて取得結果を絞り込んでください。

`get-competition-state` の `phase` には Lane 内部の進行状態が返されます。例えば開始前の待機は、配信される `state` では `READY`、照会結果では `IDLE` です。`effectiveMode` には、現在のシリーズで照会時点に有効なモードが返されます。試射は `SIGHTING`、本射は `MATCH` です。

成功応答は `ok: true` と `result`、失敗応答は `ok: false` と `error.code`・`error.message` を持ちます。どちらも `requestId`、`method`、`respondedAt` を含みます。

| 症状              | 確認すること                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `INVALID_JSON`    | 本文を JSON として読み取れない。`method` は `unknown`                                                                  |
| `INVALID_REQUEST` | 照会の形式が不正。`method` は `unknown`。`Request ID does not match topic` なら、トピックと本文の `requestId` を揃える |
| 応答がない        | 競技 ID と Lane ID、トピックの `requestId` を確認する。宛先の不一致やトピックの不正な UUID にはエラーも返さない        |

照会の処理中に購読・MQTT クライアント・Lane ID が変わった場合も、切り替え先には結果やエラーを送りません。参加先と購読を確認してから再度照会します。

取得結果の項目は [LaneQuery.ts](../../saika-protocol/src/LaneQuery.ts)、処理は [RpcRequestHandler.ts](../../saika-lane/src/main/modules/mqtt/application/RpcRequestHandler.ts) を参照してください。

## 接続の認証とアクセス範囲

接続先は [Broker URL の書き方](../GETTING_STARTED.md#broker-url-の書き方)に従います。Director と Lane は[共通の検証処理](../../saika-protocol/src/mqtt-endpoint.ts)でプロトコル、ホスト、ポートを取り出します。URL のオプションでクライアント ID や認証設定は変更できません。

ブローカーへのログインと、Lane が行うコマンド発行元の確認は別々に設定します。環境変数は起動前に設定してください。

接続先を変更しても、各アプリは同じ認証情報を使います。URL の形式やコマンド発行元の検査では、接続先が管理者の指定どおりか判断できません。[認証情報の送信先](../GETTING_STARTED.md#認証情報の送信先を確認する)を確認してから接続してください。

| 設定先   | 環境変数                                                       | 使い方                                                                                  |
| -------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Director | `SAIKA_MQTT_BROKER_AUTH_MODE`                                  | 内蔵ブローカーの認証。既定は `DISABLED`。両役割のアカウントを用意して `REQUIRED` にする |
| Director | `SAIKA_MQTT_DIRECTOR_USERNAME`、`SAIKA_MQTT_DIRECTOR_PASSWORD` | Director の接続用。ユーザー名とパスワードを対で指定する                                 |
| 各 Lane  | `SAIKA_MQTT_LANE_USERNAME`、`SAIKA_MQTT_LANE_PASSWORD`         | Lane の接続用。内蔵認証を使う場合は Director 側にも同じ対を設定する                     |
| Director | `SAIKA_MQTT_DIRECTOR_ID`                                       | コマンドの `issuerId`。省略時は保存済みの ID を使う                                     |
| 各 Lane  | `SAIKA_TRUSTED_DIRECTOR_IDS`                                   | 信頼する Director の ID をコンマ区切りで指定する                                        |
| 各 Lane  | `SAIKA_COMMAND_AUTHORIZATION_MODE`                             | 発行元の確認。既定は `ADVISORY`。下記の動作を参照                                       |

| Lane の認可モード | `issuerId` が未指定または一覧外の場合                                       |
| ----------------- | --------------------------------------------------------------------------- |
| `ADVISORY`        | 処理を続行。成功時の ACK の `warning` に `command_issuer_unverified` が入る |
| `REQUIRED`        | `MQTT_COMMAND_UNAUTHORIZED` を返す。起動には信頼する ID が 1 件以上必要     |
| `DISABLED`        | 発行元の ID を検査しない                                                    |

### 接続時の確認と役割別の制限

認証が `DISABLED` の内蔵ブローカーは `127.0.0.1` でのみ接続を受け付けます。別の PC から接続する場合は `REQUIRED` に設定し、Director と Lane に異なるユーザー名とパスワードを使ってください。各 Lane には共通の Lane 用アカウントだけを設定します。

ユーザー名とパスワードは未設定にするか、両方を指定します。空文字や空白だけの値はエラーです。認証・認可のモードも、環境変数を省略した場合だけ既定値が使われます。

認証を有効にした内蔵ブローカーは、接続時に役割とクライアント ID を照合し、クリーンセッション（`clean: true`）だけを許可します。再接続時は現在の ID で購読し直します。

| 役割     | 接続時の ID                             | 発行・購読できる範囲                                                                                                                  |
| -------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Director | Lane 用の形式は使用不可                 | `saika/` で始まるトピック                                                                                                             |
| Lane     | `saika-lane-{laneId}`。`laneId` は UUID | 自分の ID に対応する状態・着弾・ACK・照会結果などを発行する。競技状態、キュー、競技全体と自分宛てのコマンド、自分宛ての照会を購読する |

`issuerId` だけで送信者の本人確認はできません。外部ブローカーでも、コマンドの発行を Director に限定してください。端末ごとの認証や TLS が必要な場合は外部ブローカーを使います。Lane と Director の `mqtts://` 接続には OS が信頼するサーバー証明書を使います。独自の CA ファイルやクライアント証明書は指定できません。

参照先は [内蔵ブローカーのアクセス制御](../../saika-director/src/main/modules/mqtt/domain/EmbeddedMqttAccessPolicy.ts) と [Lane のコマンド認可](../../saika-lane/src/main/modules/mqtt/domain/CommandAuthorizationPolicy.ts) です。

## 詳細な入力契約

任意項目や項目間の制約を含む入力形式は、利用する版の共通契約で確認してください。

| 内容                    | 定義                                                                                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| トピック名              | [topics.ts](../../saika-protocol/src/topics.ts)                                                                                                                                                                                       |
| 機器・Lane・安全状態    | [LaneState.ts](../../saika-protocol/src/LaneState.ts)                                                                                                                                                                                 |
| 競技・タイマー・互換性  | [CompetitionState.ts](../../saika-protocol/src/CompetitionState.ts)                                                                                                                                                                   |
| 選手割当                | [LaneAssignment.ts](../../saika-protocol/src/LaneAssignment.ts)                                                                                                                                                                       |
| 着弾と観測証拠          | [Shots.ts](../../saika-protocol/src/Shots.ts)                                                                                                                                                                                         |
| 得点とヒット数          | [LaneScore.ts](../../saika-protocol/src/LaneScore.ts)                                                                                                                                                                                 |
| コマンドと ACK          | [commands.ts](../../saika-protocol/src/commands.ts)、[Acknowledgement.ts](../../saika-protocol/src/Acknowledgement.ts)                                                                                                                |
| 25m・復旧射・同点決定戦 | [TimedTargetState.ts](../../saika-protocol/src/TimedTargetState.ts)、[QualificationRecovery.ts](../../saika-protocol/src/QualificationRecovery.ts)、[CompetitionShootOffShot.ts](../../saika-protocol/src/CompetitionShootOffShot.ts) |
