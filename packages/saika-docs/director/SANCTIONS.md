---
description: Director で複数種目の登録を同じ選手に関連付け、競技後の用具検査から DSQ・DQB・AD-DSQ の記録、撤回までを確認します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 選手の本人確認・用具検査と失格判定

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

[出場登録](./README.md#参加者の入力と貼り付け) を済ませてから、大会詳細の「Championship records」→「Athlete sanctions」を開きます。複数の種目に出場している選手は、判定が及ぶ範囲を確認してください。

## 同じ選手の出場登録を関連付ける

「Recording official」と「Identity-link statement」に担当者と本人確認の根拠を入力します。氏名だけで同一人物と判断せず、出場申込書と登録内容を照合してください。

| 操作                     | 対象と手順                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Reconcile ISSF IDs       | 関連付けのない登録のうち、ISSF ID のあるものを ID ごとにまとめる。前後の空白と英字の大小は区別しない。既存の人物に追加するか、新たに人物を作成する                                                           |
| Manual identity          | 「Display name」を入力し「Link basis」を選ぶ。書類で確認した場合は「Reviewed manual match」、全件の ISSF ID が本人の ID と一致する場合は「Exact ISSF ID match」。該当する登録を選び「Create identity」で保存 |
| Link another event entry | 既存の人物に追加する登録を選ぶ。根拠を「Manual review」または「ISSF ID」から選び「Link」を押す                                                                                                               |

1 件の出場登録を複数の人物に同時に関連付けることはできません。失格の判定前に、対象者と関連する種目を確認してください。

### ISSF ID の変更や二重登録を訂正する

ISSF ID が変わると「Review the identity link for this entry.」が表示されます。「ISSF ID when linked」と「Current entry ISSF ID」を本人確認資料と照合します。ISSF ID の一致を根拠とした登録の番号を直す場合は、担当者と理由を入力して「Unlink」で解除します。番号を直した後、確認した人物に関連付け直してください。

同じ人に複数の人物 ID がある場合は、次の手順で出場登録の関連付けを訂正します。

1. 「Recording official」に担当者を入力して「Correct identity link」を開く。
2. 「Event entry to correct」で出場登録を選び「Current identity」の人物 ID を確認する。
3. 「Correct identity」で正しい人物を選ぶ。「Correction reason and source」に訂正理由と資料を記入して「Save correction」を押す。
4. 「Identity link corrections」で訂正前後の人物 ID、担当者、理由を確認する。出場登録と成績は元のまま残る。

元の人物に有効な失格判定がある間は、関連付けを解除・訂正できません。別の種目だけに適用された DSQ も該当します。誤りがあれば、権限者に判断を求めてください。

## 競技後の用具検査を記録する

大会の種目で「Equipment Control」を開きます。抽選、対象者への通知、用具の検査は現場で実施し、選定と結果を記録します。

### 選定・通知・検査結果を残す

1. 「Select athletes for testing」の「Selection basis」で選定根拠を指定する。一般抽選、具体的な根拠に基づく検査、予選上位・決勝進出の候補者、ピストルの引金検査の抽選から選ぶ。
2. 担当者と選定内容を入力し、選手を手動で選んで「Record selection」を押す。1 回に 200 人まで。「already selected on this basis」が付いた選手は、同じ根拠では重ねて選べない。
3. 書面で通知したら、通知方法と「Notice reference」、担当者、通知内容を記入し「Record written notice」を押す。通知は結果の登録前に 1 回だけ記録できる。
4. 「Outcome」を選び、下表に従って入力する。実施者、監督する用具検査ジュリー、確認内容を記入し「Record test result」を押す。結果は 1 回だけ記録できる。

| Outcome                        | 必要な記録                                                      | 記録後の手順     |
| ------------------------------ | --------------------------------------------------------------- | ---------------- |
| Passed                         | 「Tested items」に検査項目をカンマか改行で区切って 1〜50 件入力 | 合格の記録を確認 |
| Failed — confirmation required | 合格時と同様に検査項目を入力                                    | 不合格の追認へ   |
| Did not report                 | 書面による通知の記録が必須。検査項目は保存されない              | 不参集の追認へ   |

衣服やテーピングを検査した場合は「Clothing or taping check」を選び、同性の審判員が対応できたことを確認します。ピストルの引金検査の試行回数は「Attempts」で 1〜3 回を選びます。

### 不合格・不参集の追認と失格判定

「Confirm failed test / non-report」で「Calibration reference」に校正資料の参照を入力します。確認者の氏名、役割、確認内容を入力してください。確認者は用具検査ジュリーの委員長・委員または競技ジュリーの委員です。手順が正しかったことを確認して「Confirm test and procedure」を押します。

追認しても成績は変わりません。「Separate disqualification action required」の「Copy reference」で `EQUIPMENT-CONTROL:検査ID` を控えます。[失格判定](#失格判定と撤回を記録する) に進み、同じ選手・種目でこの参照を使います。

この案内は追認済みの検査に表示され、失格を登録した後も残ります。二重登録を防ぐため「Active sanctions」と検査の「Audit history」を照合してください。

[公表条件](./RESULTS.md#種目ごとの公表条件を設定する) の「Complete equipment checks and adjudications」は登録した検査が対象です。合格か無効の記録、または不合格・不参集の追認と対応する失格判定が必要です。その判定を正式に撤回した場合も処理済みになります。

### 選定を取り消す

「Voiding official」に担当者名、「Reason for voiding」に理由を入力し、「Void check」を押して確認します。取り消しても履歴は残ります。不合格・不参集を追認した後は取り消せません。

## 失格判定と撤回を記録する

「Athlete sanctions」で本人の「Record sanction」を押します。判定は権限者が行い、Director にその内容を記録します。

| Classification | 適用範囲                       | 判断の根拠                       | 記録する役割           |
| -------------- | ------------------------------ | -------------------------------- | ---------------------- |
| DSQ            | 指定種目の全ラウンド           | Jury majority                    | Jury member            |
| DSQ            | 指定種目の全ラウンド           | Post-competition equipment check | Equipment Control Jury |
| DQB            | 大会内で本人に関連付けた全種目 | ジュリーの多数決                 | Jury member            |
| AD-DSQ         | 大会内で本人に関連付けた全種目 | アンチ・ドーピングの判断         | Anti-doping authority  |

サインイン中は [操作権限と役員の役割](./OPERATIONS.md#操作権限と役員の役割) の両方が必要です。入力した氏名よりもアカウントの氏名が優先されます。サインインが任意で、誰もサインインしていない場合は入力した氏名を記録します。

1. 「Classification」と「Source event」で区分と判断の対象種目を選ぶ。大会全体に適用するときも、本人の出場登録がある種目を指定する。
2. DSQ は「Authority basis」を選ぶ。用具検査による失格なら「Post-competition equipment check」を選び、「Authority reference」に検査画面で控えた参照を貼り付ける。それ以外の判定では議事録や決定書などの参照を入力する。
3. 「Official name」「Rule reference」「Public result remark」に担当者、根拠条項、公開備考を記入する。「Incident report」と「Internal note」は任意。選手を切り替えた場合は入力済みの内容も確認する。
4. 区分に応じて「Record DSQ」「Record DQB」「Record AD_DSQ」を押し、氏名と範囲を確認して確定する。「Active sanctions」と各種目の成績を照合する。

同じ範囲に同じ区分の判定を重ねて登録できません。異なる区分が重なる場合、成績には AD-DSQ、DQB、DSQ の順で優先して反映されます。

### 判定を撤回する

「Active sanctions」の対象で「Revoke」を押します。元の判定に対応する役割で撤回を記録します。「Revoking official」に担当者、判断資料と規則の欄に各参照、「Public revocation reason」に公開する撤回理由を入力します。「Confirm revocation」を押し、対象者と区分を確認して確定してください。

元の得点と判断履歴は残ります。ほかの判定が有効なら撤回後もその判定が適用されます。適用・撤回後は [成績と公表状態、RTS 承認](./RESULTS.md) を再確認します。事務局で失格の正式判断を受けた場合は [帳票ごとの審査](../node/SELECTION.md#失格や参加区分の訂正と帳票の審査) も確認してください。
