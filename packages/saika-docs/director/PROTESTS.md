---
description: Director の Protests and Appeals での受付時刻、納付金、裁定、公表の保留と Form P・Form AP の作成を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 種目別の抗議・上訴台帳と公式様式

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

## 記録する場所を選ぶ

| 目的                                                           | 記録する画面                                                                        |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 種目ごとに口頭抗議、書面抗議、上訴の受付と裁定を保存する       | このページの「Protests and Appeals」                                                |
| 暫定掲示に対する得点抗議を登録し、公表期限と解決状況を管理する | [Publication → Score protests](./RESULTS.md#暫定結果を掲示して得点への抗議を受ける) |
| 大会本部で申告を受領し、担当者の任命・審理・送達へ回す         | [Receipt desk](./RECEIPTS.md) から事務用 Node に登録                                |

これらの記録は独立しています。大会が複数の手続を使う場合は参照番号を照合し、該当する記録ごとに処理を完了してください。

## 受付日時と納付額を記録する

種目の「Protests」→「Protests and Appeals」で「Lodge」を押します。次の表は Director の台帳が入力内容を点検する条件です。大会で適用する規則や受理の判断は担当役員に確認してください。

| Type                     | 区分               | 判断の起点からの期限 | 納付額     | 様式    |
| ------------------------ | ------------------ | -------------------- | ---------- | ------- |
| Verbal protest           | 口頭抗議           | 台帳で計算しない     | 0 ユーロ   | なし    |
| Written Form P           | 書面抗議           | 20 分                | 50 ユーロ  | Form P  |
| Final — immediate verbal | 決勝の即時口頭抗議 | 台帳で計算しない     | 0 ユーロ   | なし    |
| Appeal Form AP           | 上訴               | 30 分                | 100 ユーロ | Form AP |

1. 「Type」を選ぶ。上訴の「Parent protest」は同じ種目の有効な口頭抗議または書面抗議から選ぶ。決勝の即時口頭抗議や上訴を親にはできない。Form AP に転記する場合は元の書面抗議が必要。
2. 書面抗議と上訴は「Decision / action time」に期限の起点となる日時を入力する。「Form P reference」または「Form AP reference」に様式の参照番号を入力する。
3. 「Received at (local time)」に実際の受付日時を入力する。日時は PC の現地時刻を使う。「Fee received」には受領額をユーロ単位の非負整数で入力し、未確認なら空欄にする。
4. 「Lodged by」「Receiving official」に申立人と受付担当者を入力する。「Subject」「Statement」に件名と内容を記載する。期限後の受付を認めた場合は「Late acceptance explanation」に理由を記載する。
5. 「Record」で保存し、警告や「Receipt fields complete」を確認する。入力項目がそろっても受理や裁定は別に必要。

書面抗議と上訴の台帳では、期限ちょうどの受付は時間内です。たとえば正午が起点なら書面抗議は 12 時 20 分、上訴は 12 時 30 分を含みます。「Score protests」の登録は締切時刻に達すると終了します。

## 裁定と納付金の扱いを追記する

対象記録で「Action」を選び、「Action time (local time)」「Official」「Decision / note」に実際の日時、担当者、内容を入力します。根拠条項は「Rule reference」に記載し、「Append action」で追記します。

| Action                                                        | 内容                                                                 |
| ------------------------------------------------------------- | -------------------------------------------------------------------- |
| `FORWARDED_TO_JURY`、`NOTE`                                   | ジュリーへの付託、経過の追記。現在の状態を維持                       |
| `DECIDED_UPHELD`、`DECIDED_PARTLY_UPHELD`、`DECIDED_REJECTED` | 認容、一部認容、棄却。`OPEN` から 1 回だけ記録でき、`DECIDED` に移る |
| `FEE_REFUNDED`、`FEE_RETAINED`                                | 返金または没収。裁定後に記録し、`DECIDED` を維持                     |
| `CLOSED`、`VOID`                                              | 案件の終了、無効化。いずれも以後は追記できない                       |

裁定が得点に関係する場合は、別途 [得点の修正](./RESULTS.md#資料に基づいて得点を修正する) を行います。署名や提出が必要な場合は [公式 PDF の準備](#抗議上訴の公式-pdf-を準備する) に進みます。

## 裁定済みでも公表できないとき

[種目ごとの公表条件](./RESULTS.md#種目ごとの公表条件を設定する) で「Complete protest cases」を必須にした場合、`OPEN` と `DECIDED` は公式公表を保留します。種目と関連する競技の記録を確認します。決勝の即時口頭抗議は決勝のみが対象です。

裁定と納付金の処理を含む確認を済ませてから `CLOSED` で閉じます。公表画面を開き直し、残る未完了項目を確認してください。

## 抗議・上訴の公式 PDF を準備する

「Protests and Appeals」で記録を選び、「Print operational copy」を開きます。表示される運用記録は大会内の確認用です。公式様式への転記は、無効化していない書面抗議と上訴に対応します。

### 原本と転記内容を確認する

1. 「Transfer values to a protest or appeal form」を開く。「Time zone」は初期値の `UTC` から会場の時間帯に合わせる。日本では `Asia/Tokyo` を指定する。
2. 書面抗議は種目名とジュリー名、上訴は国名を補う。どちらも受付担当者を確認する。上訴では同じ種目の元の書面抗議と受付番号を照合する。
3. 転記する項目と実際の受付記録を確認する。各項目の「Copy」で値をコピーできる。「Complete manually」の項目は資料に基づいて補う。

対応する原本は `Edition 2025 (Second Print 07/2026)` の **未変更の 2 ページの PDF** です。再保存で内容が変わったファイルは使えません。照合に使う [原本の SHA-256](../../saika-director/src/renderer/infrastructure/forms/ProtestPdfLayouts.ts) は次のとおりです。

| 公式原本 | SHA-256                                                            |
| -------- | ------------------------------------------------------------------ |
| Form P   | `3bd6a350d6839c2fbfba66d928c18dd80e868df8624d5db677aa92d4b3f53d2c` |
| Form AP  | `6b75869147b6b4c30e05bb2cfc30c41c13f22b27c5319e963a9a1f149b40ceb5` |

### 下書きの出力と提出物の確認

1. 「Complete official PDF and check submission materials」で不足欄を補う。会議・通知時刻は原資料と照合する。一部認容は「Upheld」「Denied」の二択に自動転記されないため、記載方法を役員に確認する。
2. 「Additional supporting attachments」に添付資料の参照を 1 行に 1 件ずつ記入する。上訴には元の公式抗議様式 Form P も添える。添付資料は別途用意する。
3. 「Original official Form P PDF」または「Original official Form AP PDF」で原本を選ぶ。上限は `5 MiB`。日本語などを含む場合は必要な文字を収録した TTF または OTF フォント（最大 `30 MiB`）も指定する。
4. 「Export draft official PDF」で `Draft-P-案件ID.pdf` または `Draft-AP-案件ID.pdf` を保存する。文字が収まらない場合は短くし、添付資料を参照する。出力した両ページを点検し、必要な署名を受ける。
5. 「Check completion through」で段階を選ぶ。署名と添付資料は現物を確認してチェックを入れる。

| 確認する段階              | 確認する内容                           |
| ------------------------- | -------------------------------------- |
| Submission                | 提出までの入力欄と署名、添付資料       |
| Receipt by an official    | 提出分に加えて役員による受領までの項目 |
| Decision and notification | 裁定と通知を含む全段階の項目           |

未完了でも下書きは出力できます。原本は変更されず、PDF の署名欄は空欄のままです。出力や確認のチェックだけで署名・提出・受領は行われません。

補足入力は一時的で、台帳・裁定・成績の承認には反映されません。下書きの内容や添付資料の参照を変更したら、署名と添付資料を確認し直します。画面を再読み込みすると補足入力は消えます。
