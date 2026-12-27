---
description: 競技規則、機器メーカーの資料、Saika 各アプリと共通ライブラリの実装・テストを参照できます。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 参照元

## 一次情報

規則や製品情報は更新されるため、利用時に最新版を確認してください。

- [公益社団法人日本ライフル射撃協会 — 競技規則](https://www.riflesports.jp/support/rule/)
- [JRSF 競技ルール 2026 年 4 月 1 日版](https://www.riflesports.jp/wp-content/uploads/2026/01/2026_ALL.pdf)（ビーム個人決勝は 6.17.5-2、6.17.5-3）と[適用日の告知](https://www.riflesports.jp/2026/02/10093/)
- [公益社団法人日本ライフル射撃協会 — 協会規程](https://www.riflesports.jp/knowledge/regulations/)
- [International Shooting Sport Federation — Rules](https://www.issf-sports.org/rules)
- [DISAG — RedDot 関連マニュアル一覧](https://www.disag.de/downloads/handbuecher/#RedDot_Handbuecher)
- [DISAG — RedDot Laserziel 取扱説明書](https://www.disag.de/wp-content/uploads/reddot_laserziel-1.pdf)
- [DISAG — RedDot Pistole 製品情報](https://www.disag.de/reddot-lichtschiessen-fuer-kinder/pistole/)
- [DISAG — RS-232 クロスケーブル結線図](https://www.disag.de/wp-content/uploads/RS232_Male-Male_Crossover.pdf)
- [KNESTEL — KT RDT ZIE 1 EU 適合宣言](https://knestel.de/wp-content/uploads/2026/08/CE-Konformitaetserklaerung-KT-RDT-ZIE-1.pdf)
- [興東電子株式会社 — ビームライフル装置](https://kohto.co.jp/beam03.html)
- [興東電子株式会社 — ビームピストル装置](https://kohto.co.jp/beam04.html)

## 実装の参照先

この表のリンクから、各パッケージのソースコードとテストを確認できます。運用の手順は[文書一覧](./INDEX.md)を参照してください。

| パッケージ                             | 確認できる内容                                                                                                                                                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`saika-lane`](../saika-lane/)         | 標的の接続、着弾の処理、競技の進行、射座ごとの記録                                                                                                                                                                                             |
| [`saika-director`](../saika-director/) | 大会の設定、射座の制御、裁定、成績と帳票                                                                                                                                                                                                       |
| [`saika-vista`](../saika-vista/)       | 観客画面の設定、競技データの受信と表示                                                                                                                                                                                                         |
| [`saika-node`](../saika-node/)         | [実行手順と提出データの形式](../saika-node/README.md)、台帳の管理、証拠資料の保管、公表                                                                                                                                                        |
| [`saika-rules`](../saika-rules/)       | [競技規則の定義](../saika-rules/src/RulePackDefinition.ts)、[ISSF 種別一覧](../saika-rules/src/issf-2026/catalog.ts)、[ビーム予選](../saika-rules/src/localBeam.ts)、[JRSF ビーム個人決勝](../saika-rules/src/jrsf-2026/beam10m.ts)            |
| [`saika-protocol`](../saika-protocol/) | [MQTT トピック](../saika-protocol/src/topics.ts)、[コマンド](../saika-protocol/src/commands.ts)、[Vista の通信形式](../saika-protocol/src/Vista.ts)、[API v3 の OpenAPI 定義](../saika-protocol/contracts/v3/openapi.yaml)                     |
| [`saika-ipc`](../saika-ipc/)           | Electron の[プロセス間通信](../saika-ipc/src/index.ts)、[応答とエラーの形式](../saika-ipc/src/procedureResponses.ts)                                                                                                                           |
| [`saika-platform`](../saika-platform/) | [ファイルの置換](../saika-platform/src/replaceFile.ts)、[SQLite の関連ファイル](../saika-platform/src/sqliteFiles.ts)、[ログの保護](../saika-platform/src/privateLog.ts)、[公表資料の表示](../saika-platform/src/publicationWindow.ts)         |
| [`saika-updater`](../saika-updater/)   | デスクトップアプリの[更新処理](../saika-updater/src/UpdaterService.ts)、[配信設定](../saika-updater/src/autoUpdater.ts)、[Windows の検査](../saika-updater/src/SafeNsisUpdater.ts)、[AppImage の置換](../saika-updater/src/installAppImage.ts) |

### 画面ごとの権限とプロセス間通信

- [IPC の呼び出しと応答](../saika-ipc/README.md)と[呼び出し元の検査](../saika-platform/src/protectWindow.ts)
- [Lane の操作と印刷](../saika-lane/src/main/composition/laneIpcAccess.ts)、[Director のボードと帳票](../saika-director/src/main/infrastructure/window/boardAccess.ts)、[Vista の操作と観客表示](../saika-vista/src/main/ipcHandlers.ts)

### 大会の制御と表示

- [Director MQTT 制御サービス](../saika-director/src/main/modules/mqtt/application/DirectorMqttService.ts)
- [Director の開始時刻と送信前の検査](../saika-director/src/main/modules/mqtt/application/CompetitionTimerCommands.ts)
- [Director MQTT IPC モジュール](../saika-director/src/main/modules/mqtt/mqtt.module.ts)
- [共通 MQTT ペイロードの定義](../saika-protocol/src/index.ts)
- [電子標的への申告手順の定義](../saika-rules/src/EstComplaintPolicy.ts)と[申告時の情報](../saika-protocol/src/EstComplaintSignal.ts)
- [Vista の表示対象とデータの取得](../saika-vista/src/main/SourceAcquisition.ts)
- [Vista の表示対象の絞り込み・時計・公表状態](../saika-vista/src/renderer/viewModel.ts)
- [Vista の受信記録の保存](../saika-vista/src/main/DisplayState.ts)と[書き込みの順序](../saika-vista/src/main/SnapshotWriteQueue.ts)
- [Saika Node の HTTP API](../saika-node/src/http/routes.mjs)
- [Node の担当者登録](../saika-node/src/enrollment.mjs)と[検証ツールの検索](../saika-node/src/ledger/system-tools.mjs)

### Lane の帳票と標的装置

- [ScoreSheet のデータ生成](../saika-lane/src/main/modules/report/application/handlers/GetScoreSheetHandler.ts)
- [ScoreSheet の表示](../saika-lane/src/renderer/presentation/screens/print/components/ScoreSheet.tsx)
- [MT201 アダプター](../saika-lane/src/main/modules/target/adapters/MT201Adapter.ts)
- [MT201 レコードパーサー](../saika-lane/src/main/modules/target/adapters/mt201/MT201DataParser.ts)
- [MT201 座標変換](../saika-lane/src/main/modules/target/adapters/mt201/MT201CoordinateConverter.ts)
- [MT201 受信フレーミング](../saika-lane/src/main/modules/connection/infra/usb/mt201/MT201LineFraming.ts)
- [BPT-216 アダプター](../saika-lane/src/main/modules/target/adapters/BPT216Adapter.ts)
- [BPT-216 レコードパーサー](../saika-lane/src/main/modules/target/adapters/bpt216/BPT216DataParser.ts)
- [BPT-216 受信セッション](../saika-lane/src/main/modules/connection/infra/usb/bpt216/BPT216ProtocolSession.ts)
- [RedDot フレームの解読](../saika-lane/src/main/modules/target/adapters/disag/RedDotFrameDecoder.ts)
- [RedDot 受信セッション](../saika-lane/src/main/modules/connection/infra/usb/reddot/RedDotProtocolSession.ts)

## 関連仕様

- [標的・採点データ](./common/TARGET_SPEC.md): Saika の採点・描画に使う数値。
- [帳票](./common/PRINT_SPEC.md): Lane・Director の出力内容と制約。
- [MT201](./lane/devices/kohto/mt201/README.md)、[BPT-216](./lane/devices/kohto/bpt216/README.md)、[RedDot](./lane/devices/disag/reddot/README.md): Saika の受信形式、変換処理、検証状態。

機器資料は Saika の実装仕様です。メーカーの公式通信仕様や動作保証については、各メーカーへ確認してください。
