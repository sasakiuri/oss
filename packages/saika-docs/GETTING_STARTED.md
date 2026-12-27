---
description: Saika Lane・Director・Vista の導入と接続を、単独利用、同じ PC、会場 LAN に分けて説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 導入と接続

[マニュアルの入口](./README.md)

## 使用するアプリを選ぶ

| 使い方                       | 必要なアプリと接続先                                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 射座で練習・記録する         | 標的装置と、それに接続する PC の [Saika Lane](./lane/README.md)。単独利用なら MQTT は不要                      |
| 複数の射座をまとめて進行する | 各射座の Lane、運営用 PC の [Saika Director](./director/README.md)、共通の MQTT ブローカー                     |
| 10m の個人競技を観客に見せる | [Saika Vista](#vista-で観客表示を追加する) に Lane または Director を登録する。観客用の別 PC にも Vista が必要 |

Director の内蔵ブローカーを使って、別々の PC を会場 LAN でつなぐ例です。複数の PC を接続するには[起動前の認証設定](#別-pc-から内蔵ブローカーに接続する準備)が必要です。

```mermaid
flowchart TB
  subgraph control[運営用 PC]
    director[Saika Director] <--> broker[内蔵 MQTT ブローカー]
  end
  broker <-->|LAN| lane1[射座 1 の Saika Lane]
  broker <-->|LAN| lane2[射座 2 の Saika Lane]
  lane1 <-->|USB / シリアル| target1[標的装置 1]
  lane2 <-->|USB / シリアル| target2[標的装置 2]
```

標的装置は各 Lane に接続します。Director と各 Lane は同じブローカーへ接続します。

## アプリを用意する

[GitHub Releases](https://github.com/sasakiuri/oss/releases) から、使用する版・アプリ・OS に合うファイルを選びます。ファイル名の先頭は `Saika-Lane-`、`Saika-Director-`、`Saika-Vista-` です。連携する Lane・Director・Vista は同じリリースに揃えてください。

| OS          | 配布形式                                               |
| ----------- | ------------------------------------------------------ |
| Windows x64 | インストーラー（`.exe`）。Lane・Director は ZIP も配布 |
| Linux x64   | AppImage または Debian パッケージ（`.deb`）            |

Lane の主な動作対象は Windows 10 / 11 の x64 です。Linux では受信処理が実装されていても実機検証を終えていない機種があります。[対応機器と検証状態](./lane/SPEC.md#動作環境と対応機器) を確認してください。

macOS 版の配布は 0.4.1 で終了しました。

インストール後、[Lane 操作ガイド](./lane/README.md#起動と準備) に従って競技種別を選び、標的装置に接続します。練習用の記録で、着弾位置・射数・得点が表示され、印刷画面でも記録を確認できることを確かめてください。

Lane 単独なら、そのまま同ガイドの試射・本射の手順へ進みます。大会を一括進行する場合は、次の接続設定を行います。

## Director と Lane を接続する

| 構成                         | 最初に行うこと                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| 同じ PC だけで試す           | 内蔵の「Embedded」を使う。既定で Lane の接続先は `mqtt://127.0.0.1:1883`                                |
| 会場の複数の PC をつなぐ     | [内蔵ブローカーに認証を設定](#別-pc-から内蔵ブローカーに接続する準備)してから起動する。更新後も同様     |
| 外部の MQTT ブローカーを使う | 接続先、使用するアカウントとアクセス権を管理者に確認する。暗号化する場合は TLS 対応の `mqtts://` を使う |

### 別 PC から内蔵ブローカーに接続する準備

内蔵ブローカーの通信は認証情報を含めて平文です。会場専用の隔離ネットワークで、受信元を使用する PC に限定します。別 PC の接続を許可するには、各アプリを起動するユーザーの環境変数を次のように設定してください。

| 設定する PC        | 設定する環境変数                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| Director           | `SAIKA_MQTT_BROKER_AUTH_MODE` を `REQUIRED` にする。次の 2 組のユーザー名・パスワードも設定する |
| Director のみ      | `SAIKA_MQTT_DIRECTOR_USERNAME` と `SAIKA_MQTT_DIRECTOR_PASSWORD`                                |
| Director と各 Lane | `SAIKA_MQTT_LANE_USERNAME` と `SAIKA_MQTT_LANE_PASSWORD` を同じ値の組で設定する                 |

ユーザー名は役割ごとに別のものが必要です。パスワードも使い分け、接続先 URL に書かないでください。設定後は各アプリを起動し直します。認証モードの未設定は `DISABLED` で、同じ PC 内からだけ接続できます。空文字はエラーです。Lane がコマンドの発行元を確認する設定は[認証とアクセス範囲](./lane/MQTT_DESIGN.md#接続の認証とアクセス範囲)を参照してください。

### 1. Director で接続先を確認する

1. Director で「Settings」→「Network」を開く。サインインが必要な場合は[管理者のアカウント](./director/OPERATIONS.md#担当者の登録とサインイン)を使う。
2. 内蔵なら「Embedded」を選ぶ。既定のポートは TCP `1883`。「Broker service」が `Running`、「Director client」が `Connected` であることを確認する。
3. 「Lane connection URLs」から Lane と同じネットワークの URL を控える。「This PC only」と出た場合は同じ PC の Lane だけが接続できる。

例えば Director の IP アドレスが `192.168.10.10` なら、別 PC の Lane には `mqtt://192.168.10.10:1883` を入力します。`localhost` は入力した PC 自身を指します。必要に応じて[ファイアウォールの受信規則](#director-側のファイアウォールを確認するwindows)も確認してください。

外部ブローカーを使う場合は、手順 2・3 の代わりに「External」を選びます。「Broker URL」を入力して「Save and connect」を押し、「Director client」が `Connected` になったことを確認します。接続先の変更に失敗した場合は[直前の接続先](./director/MQTT_CONTROL.md#接続構成)も確認してください。

#### Broker URL の書き方

| 例                                | 意味                                                |
| --------------------------------- | --------------------------------------------------- |
| `mqtt://192.168.10.10`            | MQTT。ポート省略時は TCP `1883`                     |
| `mqtts://broker.example.org:8883` | TLS を使う外部ブローカー。ポート省略時は TCP `8883` |
| `mqtts://[2001:db8::2]/`          | IPv6 は角括弧で囲む。末尾の `/` は省略できる        |

ホスト名やアドレスは実際の接続先に置き換えます。ポートは 1〜65,535 の整数です。空白や認証情報、トピックのパス、クエリやフラグメントを含めると接続できません。

### 2. 各 Lane を接続する

1. Lane の「Settings」→「MQTT」で「Enable MQTT」をオンにする。
2. 「Broker URL」に接続先を入力する。
3. 「Lane Alias」に `Lane 1`、`Lane 2` のように、射座番号を含む重複しない名前を入力する。
4. 次回起動時も接続するなら「Auto Connect」をオンにする。MQTT が有効で、保存済み競技の復元が完了すると接続する。復旧画面では手動の「Connect」を使う。
5. 「Save Settings」を押し、「Connect」で接続する。`Status: connected` を確認する。
6. Director の「Competition Control」→「Lanes」に各 Lane が表示されることを確認する。

接続先を変更する場合は、先に「Disconnect」を押し、新しい URL を「Save Settings」で保存してから「Connect」で接続します。MQTT を無効にする場合も、切断してから「Enable MQTT」をオフにして保存します。設定の保存だけでは、接続先の切り替えや切断は行われません。

Lane の「General」で設定する射座番号と「Lane Alias」は別の設定です。Director の射座割には「Lanes」一覧の射座番号を使います。実際の射座と違う場合は、開始前に「Lane Alias」の番号と他の Lane との重複を確認して保存し直します。「Refresh」で番号を再確認してから射座割を反映してください。番号の決まり方は [射座番号と選手の対応](./director/MQTT_CONTROL.md#射座番号と選手の対応) を参照してください。

### 3. 競技開始前に確認する

- Lane ごとに、標的装置への接続と MQTT への接続を確認する。MQTT の接続だけでは標的の準備完了を示さない。
- Director と Lane の PC の時計を同期し、[時計差と測定時刻](./director/OPERATIONS.md#lane-の時計を測定する)を確認する。
- Director の競技種別と Lane の対応機器を確認する。互換性のエラーが出た場合は、版と選択した機器・種別を見直す。

次は [Director 操作ガイド](./director/README.md) で大会と競技を準備します。

## Vista で観客表示を追加する

対象は[10m エア・ビームの個人競技](./vista/REQUIREMENTS.md#対応範囲)です。Lane 単独でも標的や得点を表示できます。順位や公表結果を表示する場合は Director を登録します。

1. 提供元の「Settings」→「Vista」で共有を有効にし、接続先と「Pairing secret」を確認する。
2. Vista の「Data sources」で「Discover devices」を押す。検出されなければ提供元の HTTP アドレスを入力する。MQTT の URL とは別で、既定のポートは Lane が `45831`、Director が `45832` である。
3. 提供元の「Pairing secret」を入力し、「Connect source」を押す。別 PC のモニターを使う場合は[表示用 PC も登録](./vista/REQUIREMENTS.md#別の-pc-のモニターを使う)する。
4. [観客画面を作成](./vista/REQUIREMENTS.md#観客画面を作成する)して、表示先と内容を確認する。会場では[適用と描画の確認](./vista/REQUIREMENTS.md#適用と描画を確認する)まで行う。

## 接続できないとき

| 症状                          | 確認すること                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| 内蔵ブローカーが `Stopped`    | 別のアプリが同じポートを使用していないか、Director のエラーを確認する                        |
| Broker URL を保存できない     | [URL の形式](#broker-url-の書き方)を確認し、空白や余分なパスを取り除く                       |
| Lane の MQTT が接続できない   | URL、同じネットワークへの接続、ブローカー側のファイアウォールと認証設定を確認する            |
| MQTT は接続済みだが着弾しない | Lane の「Connection」で標的装置の電源・ケーブル・ポート・機種を確認する                      |
| Vista で提供元が見つからない  | 共有設定と[Vista のネットワーク要件](./vista/REQUIREMENTS.md#接続先とネットワーク)を確認する |
| Director に Lane が現れない   | 両アプリの接続先を確認し、「Competition Control」の「Refresh」を押す                         |

「This PC only」と表示されている場合は、ファイアウォールの受信を許可しても別の PC から接続できません。管理担当者向けの [MQTT 接続構成](./director/MQTT_CONTROL.md#接続構成) を確認してください。

### Director 側のファイアウォールを確認する（Windows）

Director 自身が内蔵ブローカーに接続できても、ファイアウォールが別 PC の Lane からの接続を遮断している場合があります。

複数 PC で内蔵ブローカーを使う場合は、認証を有効にして Director を起動したまま、Lane 側の PowerShell で次を実行します。IP アドレスとポートは Director の「Lane connection URLs」に合わせて置き換えてください。

```powershell
Test-NetConnection -ComputerName 192.168.10.10 -Port 1883
```

- `TcpTestSucceeded: True`：TCP 接続は成功している。Lane の Broker URL、認証設定、MQTT のエラー表示を確認する。
- `TcpTestSucceeded: False`：TCP 接続ができていない。Director のブローカーの稼働状態、ファイアウォール、PC 間のネットワーク接続を確認する。

ファイアウォールで遮断されている場合は、管理者権限で Director 側の PC に受信規則を設定します。

1. スタートメニューで `wf.msc` を検索して開く。
2. 「受信の規則」→「新しい規則」で「ポート」を選ぶ。
3. 「TCP」を選び、「特定のローカルポート」に `1883` を入力して「接続を許可する」を選ぶ。ポートを変更している場合は、その値を使う。
4. Director が使用中のネットワークのプロファイルにチェックを入れ、`Saika Director MQTT` などの名前で保存する。例えば、接続先が「プライベート」なら規則も「プライベート」に適用する。
5. 作成した規則の「プロパティ」→「スコープ」で、リモート IP アドレスを接続する各 Lane の IP アドレスに限定する。
6. Lane 側で接続確認コマンドを再実行し、成功したら Lane の「Connect」で接続する。

Windows の操作の詳細は [Microsoft のファイアウォール設定手順](https://learn.microsoft.com/ja-jp/windows/security/operating-system-security/network-security/windows-firewall/configure) と [Test-NetConnection の説明](https://learn.microsoft.com/en-us/powershell/module/nettcpip/test-netconnection) を参照してください。

## 更新するとき

競技が終了してから、次の順で更新します。

アプリに同梱された実行環境の修正も、アプリの更新と一緒に適用されます。Lane・Director・Vista をそれぞれ更新してください。

1. [Lane のデータ保存](./lane/README.md#設定と記録を保存する) と [Director のバックアップ](./director/RESULTS.md#director-のバックアップと復元) を行う。
2. 使用する版の変更内容を確認し、Director と各 Lane の更新版を用意する。
3. アプリの更新画面、または配布ファイルから更新する。
4. 両アプリの版、射座番号、競技種別、標的装置、MQTT 接続を確認する。

Lane は「Settings」→「General」の「Application Update」を開きます。「Check for Updates」を押し、ダウンロード後に「Restart & Install」で適用します。

Director は「Settings」→「Updates」の「Application updates」を開きます。「Check for updates」を押し、ダウンロード後に「Restart and install」で適用します。操作権限を有効にしている場合は管理者としてサインインしてください。Director は通常の終了時には更新を適用しません。

## 問い合わせに必要な情報

問題が解消しない場合は、次の情報を控えて [サポート窓口](../../SUPPORT.md) へ報告してください。

- 使用した Lane・Director・Vista の版、OS、標的装置の機種、内蔵・外部ブローカーのどちらを使っているか。
- 発生時刻、操作手順、期待した動作、実際の表示、エラーメッセージ。
- 対象の射座番号、競技種別、標的装置の接続状態。Director 連携時は MQTT の状態と直前の応答（ACK）も添える。

公開する情報からは、選手の個人情報、認証情報、Vista のペアリングシークレットを除きます。大会中の申告は [Lane の連絡操作](./lane/README.md#director-と連携して使う) を使い、射場役員にも伝えてください。
