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

## 複数の端末に公開状態を表示する

`book-status-display.mjs` は 1 つの冊子や帳票の状態を複数の閲覧端末に表示する、読取専用のプロセスです。大会本部の Node の API とは別に、表示用の HTTPS ポートと証明書を用意します。

### 表示サーバーを設定する

`display.json` と閲覧者の一覧は、同じオブジェクトに同名の項目を重ねず UTF-8 の JSON で保存します。設定内の相対パスは `display.json` があるディレクトリを基準にします。

次は Director の登録済み DB を読む例です。`directorPublicationSource` 全体を [登録コマンド](#事務局で-director-の読取元を登録する) の出力に置き換え、`publicationId` にその大会の認証済み冊子の ID を指定してください。

```json
{
  "host": "127.0.0.1",
  "port": 8444,
  "publicationId": "55555555-5555-4555-8555-555555555555",
  "directorPublicationSource": {
    "database": "/path/to/saika.db",
    "meetId": "11111111-1111-4111-8111-111111111111",
    "fileIdentity": "1:2:3"
  },
  "cert": "display.pem",
  "key": "display.key",
  "ca": "viewer-ca.pem",
  "viewerFingerprints": "viewer-fingerprints.json"
}
```

- `host` と `port` の既定値は上の例と同じ。このままでは同じ PC からのみ接続できる。別の端末から接続するときは会場用のアドレスで待ち受ける。[起動時の検査](./README.md#待ち受け設定で起動が止まるとき)も確認する。
- `cert` と `key` は表示用サーバーの証明書と秘密鍵。`ca` は閲覧端末のクライアント証明書を検証する CA 証明書。
- Node 発行の帳票を表示するときは `directorPublicationSource` を削除して `"publicationReader": "reader.json"` を指定する。`publicationId` にはその帳票の公表 ID を設定する。読取元は必ず一方だけを指定する。

### 閲覧端末を登録して起動する

各端末で表示用サーバーの CA を信頼済みに設定し、クライアント証明書と秘密鍵を用意します。`viewer-fingerprints.json` に、閲覧を許すクライアント証明書の SHA-256 指紋を 2 桁ずつコロンで区切って登録します。次の値は例です。

```json
["12:24:36:48:5A:6C:7E:80:92:A4:B6:C8:DA:EC:FE:10:22:34:46:58:6A:7C:8E:90:A2:B4:C6:D8:EA:FC:0E:20"]
```

配布物のルートで起動します。

```sh
node packages/saika-node/src/book-status-display.mjs display.json
```

閲覧端末では登録した証明書を選び、表示用の HTTPS アドレスを開きます。上の設定なら `https://127.0.0.1:8444/` です。証明書に接続先の IP アドレスまたはホスト名が必要です。サーバーの停止には `Ctrl+C` を使います。

### 画面の状態と復旧

サーバーは 5 秒ごとに読取元を確認し、結果を各端末に配信します。画面には冊子の版番号、公開状態、状態の版と現行版の ID を表示します。

| 画面・症状                                                            | 意味と対応                                                                                                     |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Publication register confirmed                                        | 発行元の状態を確認できた。表示した版が現行かを別途確認する                                                     |
| `Checking the publication register…`、`Checking for later revisions…` | 初回の取得中または更新の確認中。確認が終わるまで待つ                                                           |
| `Last known status · awaiting confirmation`                           | 確認待ち。`(last known)` 付きの表示は最後に確認できた値                                                        |
| `No recent confirmation · last known status`                          | ハートビートが途切れた。通信状態と読取元を確認する                                                             |
| Publication register unavailable                                      | 最新の状態を取得できない。閲覧者の登録とサーバーの状態を確認する                                               |
| `Revision missing · rechecking the publication register`              | 更新の連続性や内容を確認できない。最後の表示を残して最新の状態を取得し直す。続く場合は版と端末の登録を照合する |
| `Refreshing the publication register…`                                | 表示をいったん消して最新の状態を取得し直している。確認が終わるまで配布の判断を保留する                         |
| No current edition                                                    | 現行版の ID がない。冊子の撤回や配布の保留を確認する                                                           |
| 閲覧できない、接続が切れた                                            | 証明書、指紋の登録と設定ファイルの権限を確認する。閲覧者の一覧が不正または読取不能なら、既存の接続も閉じる     |

閲覧者の対応が変わると接続が更新されます。サーバーは購読の再開前と、リモートの照会から戻った後にも登録を再確認します。

端末は 15 秒以上ハートビートを確認できないと再接続します。接続を開始してからの時間を計り、ハートビートを受信するたびに計り直します。別のタブから戻ったときも、描画前に受信からの経過時間を確認します。

通常の再接続では前回の続きから受信します。配信の世代が変わった場合や必要な履歴が失われた場合は最新の表示全体を取得し直します。送信待ちや描画待ちが差分 256 件または合計 `2 MiB` を超えたときも同様です。

「Revision missing」の後も、同じ配信世代なら前回の記録と照合します。配信位置（`cursor`）が前回より古い場合は反映しません。位置が同じなのに公開状態の版や確認状態が変わっている場合も同様です。

## 選手別に確定成績を表示する

認証済みの Director の冊子から、個人の公表合計を閲覧端末に割り当てます。読取元に `directorPublicationSource` が必要です。`publicationReader` を使う構成や団体成績には対応していません。

### 試行と成績の対応表を保管する

大会、版と対象選手を照合し、次の形式で UTF-8 の JSON を作成します。1 ファイルの上限は `256 KiB` です。ID はすべて UUID です。例の値は実際の ID に置き換えます。

```json
{
  "format": "saika-certified-attempts-v1",
  "championshipId": "11111111-1111-4111-8111-111111111111",
  "publicationId": "55555555-5555-4555-8555-555555555555",
  "attempts": [
    {
      "attemptId": "66666666-6666-4666-8666-666666666666",
      "cellId": "77777777-7777-4777-8777-777777777777",
      "eventId": "22222222-2222-4222-8222-222222222222",
      "participantId": "33333333-3333-4333-8333-333333333333",
      "resultId": "44444444-4444-4444-8444-444444444444"
    }
  ]
}
```

- `championshipId` と `publicationId` は表示対象の大会 ID と冊子 ID。
- `attempts` は 1 件以上。`attemptId` は試行ごとに異なる ID を割り当て、冊子 ID とも区別する。`cellId` は表示する区画の ID。
- `eventId` は同じ冊子の JSON の `finalResults` から選ぶ。その種目の `results` で `subjectKind` が `INDIVIDUAL` の行を選び、`participantId` と `resultId` を転記する。同じ成績を 2 回登録できない。

Director で対象種目の「Target Examination」を開き、[調査資料の原本](../director/OPERATIONS.md#ファイルを保管し判定を残す) として対応表を取り込みます。複数の種目があるときは案件の範囲が全行を含むことを確認してください。

Node は各行の種目と一致する `EVENT`、または対象の大会 ID と一致する `COMPETITION` の関連付けを確認します。「Competition Control」で扱う競技 ID は大会 ID と異なります。種目に関連付ける場合は「Link current event」を確認します。

### 原本と端末を表示サーバーに登録する

「Stored evidence files」で「File ID」と「SHA-256」を確認し、`display.json` の最上位に次の項目を追加します。原本のハッシュ値を小文字の 16 進数 64 桁で記入します。

```json
{
  "certifiedAttemptRegister": {
    "fileId": "88888888-8888-4888-8888-888888888888",
    "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  }
}
```

`viewer-fingerprints.json` には、選手別の端末を次の形式で追加します。`fingerprint256` はその端末の証明書の指紋です。1 つの指紋に割り当てられる試行は 1 件です。共通表示と兼用できません。

```json
[
  {
    "role": "athlete-display",
    "fingerprint256": "21:43:65:87:A9:CB:ED:0F:11:33:55:77:99:BB:DD:FF:10:32:54:76:98:BA:DC:FE:01:23:45:67:89:AB:CD:EF",
    "attemptId": "66666666-6666-4666-8666-666666666666"
  }
]
```

表示サーバーを再起動し、端末ごとに「Assigned cell ID」「Attempt ID」「Participant ID」「Result ID」を照合します。`CURRENT` のときだけ「Published total」に合計が入ります。撤回や改版を確認すると合計は消えます。通信が途切れた場合は、合計が残っていても最後に確認できた時点の値です。

同じ版の差分で試行・区画・種目・選手・成績の ID は変更できません。この対応は同じ配信世代で表示全体を取得し直すときも照合します。更新の前後がどちらも `CURRENT` なら、合計点も同じである必要があります。矛盾する差分は反映せず、[画面の状態と復旧](#画面の状態と復旧)の「Revision missing」を表示します。

別の版に切り替えるときは、対応表と新しい版を照合し、取り込んだ原本と端末の登録を更新してサーバーを再起動します。

## デスクトップアプリと一緒に開く

Lane・Director・Vista では、起動時に閲覧専用の「Results Book」ウィンドウを開けます。起動引数を省略すると通常の画面だけが開きます。

1. 閲覧用のクライアント証明書と秘密鍵を端末の証明書ストアに登録する。表示サーバーの CA を信頼済みに設定する。
2. `viewer.json` を次の形式で用意し、接続先と端末の指紋を実際の登録値に置き換える。
3. アプリの起動引数に `--results-book-display=/絶対パス/viewer.json` を追加して起動する。パスに空白があるときは引数全体を引用符で囲む。

```json
{
  "origin": "https://127.0.0.1:8444",
  "viewerFingerprint": "12:24:36:48:5A:6C:7E:80:92:A4:B6:C8:DA:EC:FE:10:22:34:46:58:6A:7C:8E:90:A2:B4:C6:D8:EA:FC:0E:20"
}
```

`viewer.json` には UTF-8 で保存した通常ファイル（上限 `64 KiB`）を使います。シンボリックリンクや複数のハードリンクは使えません。上の 2 項目だけを各 1 回記載します。

`origin` は表示サーバーの HTTPS オリジンです。末尾の `/` は省略できます。ユーザー名・パスワードや、パス・クエリー・フラグメントは付けません。`viewerFingerprint` には `viewer-fingerprints.json` に登録した端末の証明書の指紋を指定します。英字の大文字・小文字は区別しません。

閲覧窓は指定先への `GET` と、同じホストとポートを使う `/subscriptions` への WebSocket 接続だけを許可します。上の例では `wss://127.0.0.1:8444/subscriptions` に接続します。別のページへの移動やファイルのダウンロードはできません。閲覧窓を開くたびに新しいセッションを使い、前の窓で選んだ証明書、接続、Cookie は引き継ぎません。

閲覧者や証明書を切り替えるときは、古い閲覧窓を閉じて登録と `viewer.json` を更新し、起動引数を付けてアプリを再起動します。起動時のエラーはアプリ側の「Results Book」ダイアログで確認できます。

- `Could not read the Results Book enrollment` は登録の読み込みに失敗した状態。起動引数のパス、ファイルの形式、接続先と指紋の書式を確認する。
- `Could not select the enrolled viewer certificate` は登録した証明書を選べず、閲覧窓が閉じた状態。接続先が `origin` と一致し、`viewerFingerprint` に対応する証明書が端末で使えることを確認する。
