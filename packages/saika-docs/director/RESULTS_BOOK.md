---
description: Director の Results Book で役員の任命、版の作成、署名、校正用 PDF の確認、認証、配布用と保管用の出力を行います。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 成績冊子の作成と認証

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

大会の「Championship records」→「Results Book」を開きます。配布できるのは「Current certified edition」に表示された現行版です。校正用 PDF は認証前の確認に使います。サインイン必須の運用では、閲覧にも「Results and adjudication」か「Administration」の権限が必要です。

## 署名する役員を登録する

「1. Championship official appointments」で大会ごとに役員を任命します。サインイン必須の運用では任命と解除に [Administration 権限](./OPERATIONS.md#操作権限と役員の役割) が必要です。

1. 「Role」と「Official name」に役職と氏名を入力する。必要なら「Organization」に所属も記入する。
2. 本人がサインインして署名する場合は「Signing account (optional)」で本人の有効なアカウントを選ぶ。アカウントの氏名が使われる。手動の確認や外部で取得した署名を使う場合は「Manual / external signature」を選ぶ。
3. 「Recorded by」に記録者、「Appointment / revocation statement」に任命の根拠を入力し「Record appointment」を押す。

同じ役職に同じ氏名やアカウントを重ねて登録できません。任命を解除する場合は記録者と解除の理由を入力して、対象者の「Revoke」を押します。

**技術代表とジュリー委員長が少なくとも 1 人ずつ必要です。** 技術代表（Technical Delegate）と、任命中のすべてのジュリー委員長が署名します。対象の委員長は RTS、競技、用具検査、射場の各「Jury Chair」です。複数の役職に任命されている場合は、任命ごとに署名します。

## 版を作って未完了の項目を調べる

「3. Generate, certify and export Results Book」を開きます。「Version prepared by」に作成者を入力し「Generate book version」を押します。「Version」と「Book ID」を確認します。開始時に大会内の版番号を予約するため、途中で作成が止まると欠番になります。

| 確認項目                                                        | 認証前に確認すること                                                                                |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 種目と公表結果                                                  | 大会に種目があり、必要な [公式公表](./RESULTS.md#結果を確認して公表する) が現在の成績と一致している |
| 参加者                                                          | 姓、スタート番号（Bib Number）、国コードが登録されている                                            |
| 役員                                                            | 技術代表とジュリー委員長が任命されている                                                            |
| [記録申請](./RECORDS.md)                                        | 未解決の申請がなく、認定済みの記録が現在の公式成績と一致している                                    |
| [300m の参考表示](./PROFILE_REVIEW.md#種目とラウンドを確認する) | 対象の 6 種目を含む冊子は、種目の公表条件を満たしていても公式認証できない                           |

作成した版に未完了の項目があれば、元の成績や登録情報を直してから新しい版を作ります。原資料や署名者の任命が変わった場合も作り直します。「Signer appointments changed」が出たら、同じ人を再任した場合でも全員の署名を集め直してください。以前の署名は元の版に残ります。

## 署名方法を選ぶ

「Signer statement」に確認文を入力し、「Signature method」を選びます。対象の版、任命と氏名を確認し、署名者ごとに操作します。

| Signature method             | 記録方法                                                                                                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Personal signature           | 本人が関連付けたアカウントでサインインし「Sign」を押す。サインインが任意で、未サインインなら手動確認として記録                                                        |
| Record an external signature | 「Signed document / evidence reference」に署名済み資料の参照を入力し「Record signature」を押す。「Recorded by」はサインイン中の記録者。未サインインなら記録者名を入力 |

サインイン必須の運用では、外部署名を記録する担当者もサインインします。認証後の署名追加や、同じ任命での二重署名はできません。

## 校正用 PDF と照合して認証する

1. 全員の署名を確認する。「Finalized by」に確認者、「Finalization statement」に確認文を入力して「Save PDF for review」で保存する。
2. ファイルの内容と「Results Certification」の冊子 ID・版番号を確認し、ファイルの SHA-256 を画面の「PDF SHA-256」と照合する。
3. 保存が完了した版で「Certify」を押し、`CERTIFIED` と「Current certified edition」を確認する。

初回に作った校正用 PDF と確認文は版に固定されます。保存をキャンセルした場合は「Save PDF for review」で同じ PDF を再保存します。確認者、確認文や中身を変更する場合は、新しい版を作成します。

## 配布用の出力と保管用の控え

現行版は「Export JSON」「Export HTML」「Export PDF」で保存できます。冊子の ID と版番号を控えてください。後日、訂正版の有無を確認する際に使います。

- PDF は校正用 PDF と同一のファイル。表紙の「Edition checked for PDF preparation」は原資料の版と署名者の任命を確認した時刻。以前の PDF では「PDF prepared」と表示される。校正用 PDF の導入前に認証した版は保存済みデータから再生成する。
- 認証時刻は HTML の表紙または JSON で確認する。役員の氏名や所属を探すには HTML をブラウザーで開き、登録時の表記でページ内検索する。
- 配布ファイルには署名者の氏名、役職、確認文、署名時刻と署名方法が載る。署名資料の参照や内部アカウント ID は事務局の記録で確認する。非公開の署名情報を含む旧 PDF は再配布できない。新しい版で署名と認証を受け直す。

旧版、撤回済みの版、参考表示のために配布が保留された版には「Save archive JSON」「Save archive HTML」「Save archive PDF」が表示されます。事務局で当時の内容を照合するための控えです。

### 保存結果を確認する

「Export history」で校正用の「Review PDF」、配布用の形式名、保管用の「Archive PDF」などを確認します。

| 状態                   | 対応                                                                      |
| ---------------------- | ------------------------------------------------------------------------- |
| Saved                  | ファイルと SHA-256 を照合する                                             |
| Cancelled              | 必要なら保存をやり直す                                                    |
| Failed                 | 表示された原因を解消する。配布前に現行版か再確認する                      |
| Completion unconfirmed | 保存完了の記録がない。Director が終了した場合は保存先のファイルを確認する |
