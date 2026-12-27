---
description: Node の publication-source と publication-status で Director の成績冊子や事務局発行の帳票が現行版かを確認し、撤回や接続障害に対応します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 配布された成績冊子・帳票の公開状態を照会する

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

配布後の撤回や差し替えは、手元のファイルだけでは分かりません。受取人は [冊子 ID で照会](#受取人が冊子-id-で照会する) します。事務局は [Director の読取元](#事務局で-director-の読取元を登録する) と閲覧者を登録します。

[事務用 Node が発行した帳票](./RESULTS.md#最終成績を確定し公表版を取得する) には、その公表 ID を使います。この場合は Director の登録を省略し、発行元の Node に照会します。どちらも v3 の照会先と `publication-reader` の登録が必要です。

## 受取人が冊子 ID で照会する

発行元から受け取った登録ファイル `reader.json` と、別経路で確認したサーバーの公開鍵の指紋を使い、[接続先を確認](./ENROLLMENT.md#接続先と操作の可否を確認する) します。配布物のルートで `BOOK_UUID` を対象の「Book ID」に置き換えて実行します。

```sh
node packages/saika-node/src/publication-status.mjs --reader reader.json --publication BOOK_UUID --notice saved-status.json
```

`saved-status.json` は Director の [Download status notice](../director/RESULTS_BOOK.md#冊子の公開状態を確認する) で保存した同じ冊子の通知です。「Download transfer notice」で保存した送付通知は使えません。状態通知がない場合は `--notice saved-status.json` を省きます。

| 結果                        | 読み方                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `verification: CONFIRMED`   | 発行元に照会できた。`checkedAt` は今回の照会時刻。`status.currentStatus` で当該版の扱いを確認する                                           |
| `verification: UNCONFIRMED` | 現在の公開状態を確認できない。`error` を調べ、配布の判断を保留する。`lastKnown` は保存した通知または最後に照会できた状態で、なければ `null` |
| 結果の JSON が出ない        | 標準エラーを確認し、公表 ID の形式や保存通知の種類、ID の一致を見直す                                                                       |

照会できた場合でも `WITHDRAWN` は撤回済みです。`SUPERSEDED` は旧版、`REVIEW_REQUIRED` は要確認です。`CURRENT` が現行版です。`headPublicationId` が `null` なら現行の ID はありません。

1 回だけ実行した場合は確認成功で終了コード 0、未確認や入力エラーで 1 を返します。`--watch` を付けると結果を出すたびに 5 秒待って再照会します。`Ctrl+C` で終了します。

`lastCheckedAt` は今回の実行で最後に確認できた時刻です。保存通知を渡しても、まだ発行元に確認できていなければ `null` です。再接続時に状態を取得し直します。発行元が切り替わった場合は登録内容を確認し、新しく照会を始めます。

## 事務局で Director の読取元を登録する

1. Director と同じ PC に [事務用 Node](./README.md) を用意する。`node.json` の `meetId` は Director の大会 ID と一致させる。
2. 更新した Director で大会を開く。Node の実行アカウントに、現行のローカル DB と SQLite の `-wal`、`-shm` ファイルの読取権限を付ける。
3. 配布物のルートで次のコマンドを実行する。ファイル名と `CHAMPIONSHIP_UUID` は実際の DB と大会 ID に置き換える。

```sh
node packages/saika-node/src/publication-source.mjs --database /path/to/saika.db --meet CHAMPIONSHIP_UUID
```

出力された `directorPublicationSource` を `node.json` の最上位に追加します。`database`、`meetId`、`fileIdentity` は組で使い、Node 自身の台帳は別のファイルにします。`ACTIVE` モードで再起動し、[受取人を登録](./ENROLLMENT.md) してください。`RECOVERY` や `REPLAY` では現行の状態を確認できません。

Director の読取元から提供されるのは、この大会で認証済みの冊子の ID、公開状態、その版、現行版 ID と確認時刻です。署名資料、撤回の決定書や内部の案件記録は渡しません。

### データベースを復元したとき

ファイルが入れ替わると同じパスでも照会が止まります。`PUBLICATION_SOURCE_UNAVAILABLE` が続く場合は、読取権限と対象ファイルを調べます。[復元手順](../director/RESULTS.md#バックアップから復元する) に従い、認証・撤回履歴を照合してから、現行のファイルを再登録して Node を再起動します。稼働中のファイルに直接上書きしないでください。

照会先がない場合は、受取人から事務局に版番号と冊子 ID を伝え、最新の状態通知を依頼してください。
