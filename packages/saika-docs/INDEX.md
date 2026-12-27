---
description: 操作ガイド、機器の受信互換仕様、競技・帳票の資料、文書の保守に関する参照先を案内します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 文書一覧

[マニュアルの入口](./README.md)

## 操作マニュアル

- [導入と接続](./GETTING_STARTED.md)：アプリの選択、接続、更新、問い合わせ
- [Lane 操作ガイド](./lane/README.md)：標的接続、試射・本射、表示、印刷、計時設定、データ保存と復元
- [Director 操作ガイド](./director/README.md)：大会登録、射座割、競技の開始から終了
- [Director 運用ガイド](./director/OPERATIONS.md)：担当者と権限、射座の抽選、スタートリスト、開始条件と標的検査、25m・決勝、銃器故障、中断対応、標的調査
- [用語集](./common/GLOSSARY.md)：画面の用語、略語と各アプリでの意味

## Director での受付と審理

- [Director で申告を受け付ける](./director/RECEIPTS.md)：接続、分類と範囲、紙の受付、追記、再送
- [Director で申告を審理して投票する](./director/HEARINGS.md)：付託、委員の交代、採決、個人裁定
- [上訴の受理・期限と再審査](./director/APPEALS.md)：送達、受理不能、差し戻し、執行停止、誤記更正
- [裁定の適用・送達と案件の終結](./director/DECISIONS.md)：作業の照合、受領、写しの交付、取下げ
- [案件の関連付けと外部機関への引き継ぎ](./director/HANDOVER.md)：紹介票の保存、資料の送付、後任者の確認

## Director での成績管理と記録の保管

- [Director 成績・データ保管ガイド](./director/RESULTS.md)：成績確認・印刷・修正・公表、事故報告、用具検査と失格判定、抗議台帳、原資料の自動取得、バックアップと復元
  - [300m の参考表示と公表の確認票](./director/PROFILE_REVIEW.md)
  - [決勝の順位審査と最終宣言](./director/PLACEMENTS.md)
  - [誤射・過剰弾と決勝の違反を審査する](./director/IRREGULAR_SHOTS.md)
  - [選手の本人確認・用具検査と失格判定](./director/SANCTIONS.md)
  - [種目別の抗議・上訴台帳と公式様式](./director/PROTESTS.md)
  - [新記録・タイ記録の申請と認定](./director/RECORDS.md)
  - [成績冊子の作成と認証](./director/RESULTS_BOOK.md)

## 大会事務局と Node

### Node の導入と担当者登録

- [Saika Node の導入と起動](./node/README.md)：台帳、証明書、設定例、起動・停止、受付前の確認
- [事務用 Node の配布・更新・保守終了](./node/OFFICE.md)：導入試験、署名付き更新、復旧演習、保守終了と削除
- [Node の担当者登録と接続確認](./node/ENROLLMENT.md)：権限の一覧、発行と取り消し、有効期間、API の応答とエラー
- [大会規則の採用・役員の任命と委任](./node/AUTHORITY.md)：承認の照合、選手の兼務、再委任と終了
- [個人の模擬入力と得点の再生](./node/SIMULATION.md)：入力元の交換・共有、模擬大会の時計、得点の審査

### Node での申告・日程と会場間の同期

- [案件の原本・証拠の提出と保全](./node/EVIDENCE.md)：添付、受付の間隔、容量、再送、保全と解除
- [抗議料の収納・返金・免除を記録する](./node/FEES.md)：決済端末の停止、金額と残額、規程の競合
- [日程変更・延期・取り消しと技術会議](./node/SCHEDULE.md)：変更案、議事録、出場枠の重複、延期後の照合、会議室の返却
- [会場間の受付台帳の同期と復旧](./node/VENUES.md)：会場登録、起動ごとの許可、未受領件数、送受信の復旧
- [受付窓口の締めと成績作成前の確認](./node/COVERAGE.md)：紙の未入力番号、確認書、追加申告、候補の確認

### Node での成績の取込と公表

- [会場成績の提出と訂正](./node/SUBMISSIONS.md)：会場の設定、ODF 2024、未着と欠場、裁定の反映
- [保管した予選原資料の取込と重複の確認](./node/IMPORTS.md)：対応表、隔離、区画の特定、再発行、撤回
- [会場成績から候補を作り、速報・最終成績を公表する](./node/RESULTS.md)：順位規則、予約・中止、承認、正式掲示と期限
- [成績冊子・帳票の公開状態を照会する](./node/PUBLICATION.md)：読取元、受取人の照会、撤回と旧版

### Node での保全・照合と閉会後の処理

- [受付台帳のバックアップと復元](./node/BACKUP.md)：受付控え、定期保全、復元候補の比較、読み取り専用の復元
- [保管した裁定・原票・収集記録の照合](./node/ARCHIVE.md)：補填、採用点、機器の審査、未着の連番、裁定の公開、残存資料
- [個人予選の保管・選考と訂正後の再確認](./node/SELECTION.md)：順位表の再現、辞退・繰り上げ、訂正、失格の影響
- [閉会後に役員報告を提出する](./node/REPORTS.md)：報告書、抗議・上訴簿、送付記録と受領の確認
- [事務局の引き継ぎと大会の終結](./node/CLOSEOUT.md)：集計表の署名、現場の最終台帳、未解決案件の処置、終結記録

## 外部仕様・連携仕様

操作マニュアルと併せて、入力、状態、出力、対応範囲を確認する資料です。

| 分類               | 資料                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 通信と復旧         | [MQTT 連携仕様](./lane/MQTT_DESIGN.md)、[Director MQTT 制御・運用](./director/MQTT_CONTROL.md)                                                         |
| Lane の仕様・検証  | [Lane 製品仕様](./lane/SPEC.md)、[Lane 操作確認シナリオ](./lane/TESTS.md)                                                                              |
| 機器の受信互換仕様 | [MT201](./lane/devices/kohto/mt201/README.md)、[BPT-216](./lane/devices/kohto/bpt216/README.md)、[DISAG RedDot](./lane/devices/disag/reddot/README.md) |
| 競技と帳票         | [競技種別定義](./common/COMPETITION_TYPES.md)、[標的・採点データ](./common/TARGET_SPEC.md)、[帳票仕様](./common/PRINT_SPEC.md)                         |
| 成績照合の入力     | [独立バックアップの取込形式](./director/EST_BACKUP.md)：JSON・CSV・TSV、照合キー、得点単位、エラー対応                                                 |

## 観客表示

- [Vista の設定と表示](./vista/REQUIREMENTS.md)：接続、モニター設定、表示切替、会場での検証
  - [端末登録と画面設定](./vista/REQUIREMENTS.md#端末登録と画面設定)
  - [保存と復元](./vista/REQUIREMENTS.md#保存と復元)
  - [アプリの更新](./vista/REQUIREMENTS.md#アプリの更新)
- [Vista のパッケージ説明](../saika-vista/README.md)：起動・ビルドと運用の手順（英語）

## 権利・出典

- [第三者表示と免責](./NOTICE.md)
- [参照元](./SOURCES.md)
- [Saika Docs の変更履歴](./CHANGELOG.md)

## 開発・文書の保守

文書の編集、サイトの起動・検証・配布は [サイト開発ガイド](../../docs/reference-nextjs.md) を参照してください。

アプリの構成、データの流れ、変更時の制約は [アーキテクチャ](../../ARCHITECTURE.md) を参照してください。
