---
description: 複数会場の Node を MQTT 5 で接続し、署名付きの受付記録、未受領件数、送信元・受信側の復旧位置を照合する手順です。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 会場間の受付台帳の同期と復旧

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

会場ごとに [Node とローカル台帳](./README.md)を用意します。`ACTIVE` の Node は、同じ大会の受付や提出・手続の版を識別する記録を交換します。記録に含まれるのは案件 ID、受付番号、版、ダイジェストなどです。申告本文や原本は発行元で管理します。相手の台帳だけから原本を復元できません。

## 会場と送受信方向を登録する

1. 両会場の管理者が作業領域と大会の ID を照合する。会場ごとに別の Node ID と保存世代（`storeEpoch`）を使う。
2. MQTT 用のクライアント証明書の CN を自会場の Node ID にする。ブローカーの CA、端末証明書と秘密鍵のほかに、署名用の Ed25519 鍵を用意する。
3. 相手の公開鍵のフィンガープリントと保存世代を別経路で照合する。フィンガープリントは DER 形式の SubjectPublicKeyInfo の SHA-256 を小文字の 16 進数で表したもの。
4. `node.json` の `venueSync` に同期用の非公開 JSON ファイルのパスを指定する。その中のパスは同期用ファイルのあるディレクトリが基準になる。

同期設定には `256 KiB` 以下の通常ファイルを使います。UTF-8 の JSON オブジェクトで保存し、`peers` の各要素を含め、同じオブジェクトの中で項目名を重複させないでください。

### 同期設定の例

下記は 1 会場へ送信する設定です。例の ID、ホスト、ファイル名を実際の値に置き換えます。相手側は `peers` にこちらの ID と公開鍵を指定し、送受信の真偽値を入れ替えます。

```json
{
  "workspaceId": "00000000-0000-4000-8000-000000000001",
  "meetId": "00000000-0000-4000-8000-000000000002",
  "nodeId": "00000000-0000-4000-8000-000000000013",
  "storeEpoch": "00000000-0000-4000-8000-000000000005",
  "broker": "mqtts://venue-broker.example:8883",
  "caFile": "broker-ca.pem",
  "certificateFile": "venue-client.pem",
  "keyFile": "venue-client.key",
  "signingKeyFile": "venue-signing.key",
  "peers": [
    {
      "workspaceId": "00000000-0000-4000-8000-000000000001",
      "meetId": "00000000-0000-4000-8000-000000000002",
      "nodeId": "00000000-0000-4000-8000-000000000004",
      "storeEpoch": "00000000-0000-4000-8000-000000000006",
      "publicKeyFile": "peer-signing.pub",
      "sendCaseRegister": true,
      "receiveCaseRegister": false
    }
  ]
}
```

| 設定                                      | 条件                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `workspaceId`、`meetId`                   | 両側とも `node.json` と同じ値。`peers` で省略すると自会場の値を継承し、異なる値を明記すると起動時に拒否される |
| `nodeId`、`storeEpoch`                    | それぞれ UUID。`node.json` で `nodeId` を指定している場合は同期設定と合わせる                                 |
| `broker`                                  | `mqtts://` または `wss://`。パスの指定は WSS のみ。ユーザー名・パスワード・クエリ・フラグメントは入れない     |
| `peers`                                   | 1〜128 件。自会場を含め、Node ID と署名鍵を重複させない                                                       |
| `sendCaseRegister`、`receiveCaseRegister` | 双方を真偽値で指定し、少なくとも一方を `true` にする。指定した方向で大会の過去の記録も交換する                |

ポート 443 で接続する場合は `wss://venue-broker.example/mqtt` など、管理者が確認した URL を使います。WSS のパスに空白を含めるときは `%20` で表します。ポート番号に 0 は使えません。本番のホスト名、パス、CA、端末証明書で接続を試してください。設定を変更したときは、相手の削除も含め Node を再起動します。`RECOVERY` と `REPLAY` ではブローカーに接続しません。

### ブローカーとトピック

[Lane と Director の MQTT](../lane/MQTT_DESIGN.md) と区別して、会場間では MQTT 5、TLS 1.2 以上、クライアント証明書による認証を使います。ブローカーでは証明書の CN を使い、自会場を送信元とする発行と自会場宛ての購読だけを許可します。[Mosquitto の設定例](../../saika-node/venue-exchange.md#enroll-venues)も参照してください。

トピックは `saika/v3/{workspaceId}/venues/{receiverId}/from/{senderId}/{kind}` です。`hello`、`challenge`、`proof`、`accept` で接続を確認します。受付記録は `record`、新着通知は `notice`、受領は `receipt`、拒否は `reject` です。応答では送受信の ID が逆になります。

QoS 1、クリーンセッションで配信し、メッセージをブローカーに保持させません。上限は `256 KiB` です。ブローカーの `PUBACK` を受けても、相手の保存はまだ確認できません。受信側の署名付き受領記録を確認します。

## 任命・裁定・公表の許可を得る

会場の同期用 Node でこれらの業務を行うには、起動のたびに当該プロセス用の許可を得ます。管理者は会場端末とは別の PC に、Node ごとに 1 つの許可台帳を置きます。台帳と秘密鍵を会場端末の複製やバックアップに含めないでください。

管理者とやり取りする要求、許可、停止の記録には、それぞれ `8 KiB` 以下の通常ファイルを使います。文字コードと項目名には[同期設定と同じ条件](#会場と送受信方向を登録する)が適用されます。

1. 初回に管理者の PC で次のコマンドを実行し、出力の `venueAuthorityWitnessPublicKey` を会場側の `node.json` の最上位に設定する。公開鍵の再確認には `public` を使う。

   ```sh
   node packages/saika-node/src/venue-authority-witness.mjs init WITNESS.sqlite WORKSPACE_UUID NODE_UUID
   node packages/saika-node/src/venue-authority-witness.mjs public WITNESS.sqlite
   ```

2. 会場の Node を起動し、台帳の隣にできる `LEDGER.authority-request.json` を管理者に渡す。`LEDGER` は拡張子を含む台帳のファイル名。管理者が対象の大会、Node、保存世代を照合し、要求ファイルを指定して許可を発行する。

   ```sh
   node packages/saika-node/src/venue-authority-witness.mjs permit WITNESS.sqlite REQUEST.json
   ```

3. 出力の JSON を会場の台帳の隣に `LEDGER.authority-permit.json` として置く。
4. 正常終了時に作成される `LEDGER.authority-stopped.json` を管理者に渡す。管理者はそのファイルを指定し、次の許可を出す前に解放する。

   ```sh
   node packages/saika-node/src/venue-authority-witness.mjs release WITNESS.sqlite STOPPED.json
   ```

通信断や異常終了の後も許可は残ります。署名付きの停止記録がないときは同じ ID を保留し、端末を隔離して台帳を照合してから新しい ID を登録してください。保留中も会場での申告や証拠の受付、保存した記録の照会は続けられます。

## 同期の進み具合を確認する

窓口を開いたまま、調べたい会場の端末で実行できます。`venue:status` の概要、詳細、送信元を指定した照会の順です。

```sh
node packages/saika-node/src/venue-sync/status.mjs --config node.json --summary
node packages/saika-node/src/venue-sync/status.mjs --config node.json
node packages/saika-node/src/venue-sync/status.mjs --config node.json --peer PEER_UUID --after 0 --limit 50
```

`--peer` には送信元の Node ID を指定します。`records` に、現在の保存世代で `--after` の番号より後に受けた記録が返ります。`--limit` は 1〜200 件で既定は 50 件です。

| 表示・項目                              | 意味と確認点                                                                                                      |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `streams[].persistedThrough`            | 1 番から連続して保存した最後の番号。受付番号とは別の連番                                                          |
| `streams[].highestStoredSeq`            | 保存した最大の番号。連続した最後の番号と異なるときは、独立して保管したバックアップで欠番を調べる                  |
| `receipts`                              | 送信側で照合した受領位置。受信側の `persistedThrough` と比較する                                                  |
| `connectionIncident`                    | 同じ障害を 1 件に集約。優先度、担当者、次の操作、宛先別の未受領件数。再接続時までの記録を相手が受領すると解消する |
| 「Current backlog」・`deliveryBacklog`  | 再接続後の受付も含む未受領件数。`unknown` なら台帳の連番と受領位置を照合する                                      |
| 「Latest filing notice」・`liveNotices` | 新着の案件 ID と連番。保存の進み具合は `persistedThrough` を見る                                                  |
| `lastShutdown`                          | 正常終了時の台帳の位置と受領状況。再起動後も終了時の値を保持する。異常終了後は時刻を確認する                      |

### 多数の記録と新着通知

一度に扱う範囲は最大 64 件です。送信側は欠番の手前までを送り、相手から受領を確認して次の範囲へ進みます。双方が対応することを確認し、両会場の `peers` で次の設定を有効にしてください。

- `batchCaseRegister: true` で連続する記録を一括送信する。受信側は個別に署名を照合し、まとめて保存してから受領を返す。
- さらに `liveCaseNotices: true` で回収中にも新着を確認できる。未送信の通知は新しいものに置き換わる。元の記録は連番で残る。

### Linux の受付専用端末でメモリ使用量を確認する

受付専用の Node では、[通常の起動](./README.md)に代えて次の設定を試せます。会場間の同期を指定した `node.json` を使います。

```sh
MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=65536 \
  node --optimize-for-size --max-semi-space-size=1 --max-old-space-size=32 \
  packages/saika-node/src/main.mjs --config node.json
```

`32 MiB` の上限は V8 のヒープのうち、古い世代の領域にだけ適用されます。本番と同じ TLS 接続数、窓口数と記録件数で、プロセス全体の常駐メモリ量を測ってから採用してください。

会場間の同期を有効にして新しい台帳を作る場合、SQLite のページサイズは `1 KiB` です。既存の台帳のページサイズは変わりません。受付が落ち着くと、Node はバックグラウンドで WAL の内容を台帳に反映します。読み取りの完了までは、SQLite が WAL 内の古いページを保持する場合もあります。

## 接続が切れたとき

両側はローカルに記録を残します。再接続の待ち時間は最初が 1〜2 秒で、失敗が続くと最大 30 秒まで延びます。購読に成功すると初期値に戻ります。送信枠が空くと待機中の要求を送り、送信済みで応答がない場合は 2 秒以上空けて再送します。受領を確認した位置から続きを送信します。

| `holds` などに表示される状態 | 対応                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `UNRECOVERABLE_RANGE`        | 必要な範囲を送れない。最後に確認した受領位置を維持し、両会場で足りない記録を照合する                         |
| `STORE_REGRESSION`           | 受領済みの範囲が受信側で欠けている。送信側の `receipts` と受信側の `persistedThrough` を照合する             |
| `VENUE_IDENTITY_CONFLICT`    | 同じ ID での接続が検出された。同期と新しい任命・裁定・公表が保留される。再起動や同期設定の解除後も保留は続く |

ID が重複した場合は両端末を同期回線から切り離し、双方の原本を照合します。重複した接続資格を取り消し、確認済みの端末を新しい保存世代と署名鍵で登録してください。各同期先でも新しい登録を確認します。

## 受信側の台帳を復旧する

稼働中の台帳で登録済みの世代を変更する場合、自会場・同期先の該当する設定に `previousStoreEpoch` として直前の世代を指定します。署名鍵の変更にも新しい世代が必要です。以前の登録・保留・記録は残ります。

受信側をバックアップから復旧する場合は、同じ会場 ID に新しい保存世代を登録し、以前の世代を指定します。新しい受信台帳を初期化したら、受信側の Node を停止します。次のコマンドで保管時点の SHA-256 を照合し、署名を確認できた連続した受付記録を取り込みます。

```sh
node packages/saika-node/src/venue-recovery.mjs restore --config receiver.json --peer SENDER_ID --archive BACKUP --sha256 ARCHIVE_SHA256 > receipt.json
```

受信側が発行した控えを送信側へ渡します。送信側も Node を停止し、次のコマンドで新しい受信側の署名と、自分の台帳にある同じ範囲の記録を照合します。

```sh
node packages/saika-node/src/venue-recovery.mjs confirm --config sender.json --peer RECEIVER_ID --receipt receipt.json
```

両側の Node を起動すると、確認済みの最後の番号の次から配送が始まります。復旧時の控えは `recoveredPrefixes`、その後の配送に対する受領位置は `receipts` で確認できます。

## 送信元を復元して照合する

受付記録の送信元を古いバックアップから復元したら、受信側にもバックアップを作ります。事務用 Node で次のコマンドを実行してください。送信元の ID と当時の保存世代を指定し、それぞれのバックアップを作ったときに控えたハッシュを入力します。

```sh
node packages/saika-node/src/archive.mjs compare-origin /archives/sender /archives/receiver --origin NODE_ID --epoch STORE_EPOCH --sha256 SENDER_DIGEST --other-sha256 RECEIVER_DIGEST
```

受領した各記録の署名を確かめるには、送信元の管理者と別経路で照合した公開鍵を `--origin-key FILE.pem` で指定してください。`receiver.verifiedReceivedMarkers` は署名と台帳の内容が一致した件数です。欠落の有無は送受信側の連番で確認します。仲介サーバーは署名済み記録の配送を遅らせたり止めたりできるため、配送の確認には送信側の控えも使ってください。

`commonThrough` は双方で連続して一致した最後の番号です。`RECEIVER_HAS_LATER_MARKERS` が出たら、`remaining` に示された番号の範囲は受信側だけに残っています。受信側に残るのは案件の版を特定する記録です。申告本文は受付控えや原本と照合してください。欠番や内容の食い違いが出た場合も、双方のバックアップを保管します。

復元した台帳は照会用に保管します。受付を再開するときは、新しいデータベース、送信元 ID、保存世代、鍵を用意して受信側に登録してください。受信側では従来の台帳を使い続けると、旧送信元の記録も後から照合できます。
