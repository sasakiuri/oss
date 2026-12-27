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

## 冊子の公開状態を確認する

`CERTIFIED` は認証を受けた版です。後から別の版を認証すると、以前の版は認証済みでも公式に配布できなくなります。配布の前に「Current certified edition」の版番号と「Book ID」を確認します。

「Download status notice」で当該版の状態を JSON に保存します。`publicationId` は対象の冊子 ID、`confirmedAt` は照会時刻、`statusRevision` は公開状態の版です。`headPublicationId` は現行版の冊子 ID で、現行版がなければ `null` です。確認のたびに新しい通知を保存してください。

| currentStatus     | 意味と対応                                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `CURRENT`         | 現行版。配布に使える                                                                                       |
| `SUPERSEDED`      | より新しい認証済みの版がある。配布を止め、現行版の有無を確認する                                           |
| `WITHDRAWN`       | 撤回済み。事務局の記録で決定者、決定書、理由、記録者を確認する                                             |
| `REVIEW_REQUIRED` | 参考表示の対象を含むため配布を保留。「Reference results only — official distribution on hold」が表示される |

## 撤回と訂正通知を記録する

1. 正式な撤回の決定を受けたら、対象の版と ID を照合し「Withdraw this edition」を開く。
2. 「Withdrawal decision issued by」に決定者を記入する。「Signed decision reference」と「Withdrawal reason」に署名済み決定書の参照と理由を入力する。未サインインなら記録者も入力する。「Record withdrawal」を押す。
3. `WITHDRAWN` と決定内容を確認する。最新の認証済み版を撤回すると「No current certified edition」になる。旧版が現行版に戻ることはない。
4. すでに配布した写しの受取人に事務局から連絡する。撤回した版の「Correction notices」で「Recipients and channel」に通知先と連絡手段を記入する。
5. 「Notice issued at」と「Correction notice reference」に実際の通知日時と控えの参照を入力する。「Limits on recovering distributed copies」に回収状況と所在を確認できない写しの範囲を記入する。
6. 未サインインなら記録者も入力し「Record issued notice」を押す。複数の手段で連絡した場合は、通知ごとに追記する。

撤回は版ごとに 1 回だけ記録できます。訂正通知は撤回済みの版に対して、実際に通知した後に記録します。いずれの操作でも、Director から受取人への連絡や配布済みのファイルの回収は行われません。

## 外部システムへの送付と受領を記録する

「Export history」で、実際に送ったファイルの保存時刻、形式、SHA-256 を照合します。「Saved」と表示された配布用ファイルで「External system transfers」を開きます。校正用や保管用のファイルは対象外です。

### 送付ごとに ID を発行する

1. 現行版を先方に送った後、「Transfer」で「New dispatch」を選ぶ。「Recipient system」に送付先を記入し「Transfer event」の「Dispatched」を確認する。
2. 「Event time」に送付日時、「Evidence reference」に送付控えの参照を記入する。送付日時はファイルの保存処理を始めた時刻以降で、現在までに限る。
3. 未サインインなら「Recorded by」に記録者名を入力する。「Record transfer event」を押して「Transfer ID」を控える。

「Download transfer notice」で送付通知の JSON を保存できます。`transfer` に送付 ID、出力 ID、冊子の版番号、ファイル形式、SHA-256 と送付先が入ります。`publication` は通知を作成したときの公開状態です。必要に応じて先方に渡してください。

### 受領・採用と訂正連絡を追記する

送付に使った出力で同じ「Transfer ID」を選びます。「Transfer event」を選び、実際の日時と証跡の参照を入力し「Record transfer event」を押します。

| Transfer event     | 記録する時点                                                                 |
| ------------------ | ---------------------------------------------------------------------------- |
| Received by system | 送付後に先方から受領の証跡が届いたとき                                       |
| Adopted by system  | 受領を記録し、先方がその版を採用したと確認できたとき。採用日時は受領日時以降 |
| Correction sent    | 送付した版が現行版でなくなり、撤回や訂正を先方に知らせたとき                 |

受領と採用では、先方の証跡に記載された配布ファイルの SHA-256 を使います。「SHA-256 from receiver evidence」には小文字の 16 進数 64 桁で入力します。受領証そのもののハッシュ値を入力すると一致しません。

一致しない場合は送付 ID、出力形式、送ったファイルと先方の証跡を照合します。履歴には記録時点の公開状態とその版、現行版があればその冊子 ID が残ります。

## 表彰と訂正後の対応を記録する

### 授与した内容を残す

当時の成績を載せた認証済みの版で「Award records」を開きます。

1. 「Presentation」で「New presentation」を選び、「Award recipient」に受取人、「Award presented」に実際に渡した賞を入力する。
2. 成績を特定できれば同じ版の JSON で `finalResults[].results[].resultId` を確認する。「Result ID from the certified edition」にその ID を入力する。この版に 1 回だけ現れる ID を使う。
3. 「Award event time」に授与日時、「Award evidence reference」に表彰台帳や受領書の参照を入力する。未サインインなら記録者を入力し「Record award event」を押す。

### 後の版と比較する

元の授与記録の「Compare with edition」で後の版を選び「Compare award records」を押します。「Draft」の版とも比較できます。同じ種目・ラウンド、参加者、個人や団体の区分を使って行を探します。

| 表示の一部                                | 確認すること                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------- |
| Check the presentation register           | 元の成績を一意に特定できない。ID を記録しなかった場合も表彰台帳で確認する |
| no matching result、Several results match | 後の版に該当行がない、または複数ある。氏名と出場登録を確認する            |
| different result ID                       | 後の版が別の成績 ID を参照している                                        |
| result differs                            | 成績行の内容が変わった。氏名、順位、得点などを両方の版で確認する          |
| different source revision                 | 成績行の内容は同じで、元の成績の版が異なる                                |
| result agrees                             | 成績 ID、行の内容、元の成績の版が一致する                                 |

「Result correction」には関連する案件 ID と判断 ID が表示されます。撤回済みは「Withdrawn」で識別します。「Team roster request」では [団体名簿の変更申請](./RESULTS.md#団体名簿の版と変更申請) の案件 ID と名簿の版を確認します。

### 授与後の対応を追記する

訂正版を認証した後、元の版の「Presentation」で対象の授与記録を選びます。「Revised edition」で後の認証済みの版を選び、「Action taken」に賞状の交換など実際の対応を記入します。

対応日時は、授与日時と訂正版の認証日時のうち遅い方から、現在までの範囲で指定します。資料の参照を入力し「Record award event」で保存してください。元の授与記録と後日の対応がそれぞれ履歴に残ります。
