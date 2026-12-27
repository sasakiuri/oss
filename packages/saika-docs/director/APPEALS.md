---
description: Ballot desk で上訴の根拠、送達、期限を照合します。事務用 Node での受理・受理不能の裁定、差し戻し、執行停止、誤記更正と再審査の手順も示します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 上訴の受理・期限と再審査

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

[上訴の受付](./RECEIPTS.md#上訴の受付)では、元の裁定と別の案件として記録が残ります。受付の時点で受理や停止が決まるとは限りません。元の裁定時に採用した規則と申告内容を照合してください。

## 受理の判断を担当機関に付託する

[Ballot desk](./HEARINGS.md#ballot-desk-に接続する) の「Manage assigned cases」で対象を開きます。上訴と元の裁定の両方の案件を閲覧できる権限が必要です。

1. 「Appeal procedure」の「Decision under review」で元の裁定 ID と版を照合する。「Finality rules」と通常上訴の可否を確認する。
2. 「Eligible claimants」で申立人の資格を調べる。代理の場合は「Claimed relationship」を委任状などの資料と照合する。
3. 「Route appeal for admissibility review」で「Admissibility authority policy」を確認し、理由を入力する。「Review operation」→「Confirm operation」の順に押す。付託後も受理の可否は未決。

元の裁定や適用手続を特定できなければ、原本を取り寄せて確認してください。通知の閲覧には元の案件で送達記録を扱える任命も必要です。

## 送達記録と上訴期限を照合する

「Original decision notices」で元の受付番号と「Appeal deadline rule」を開きます。「Notice evidence」で発送、受領、受取拒否、送達不能の記録を選びます。通知先、根拠資料と元の発送を照合してください。

- 「Occurred」は送達などの事実が起きた時刻。「Evidence recorded」は証拠に記載した記録時刻。「Entered in ledger」は台帳に記帳した時刻。
- 「Appeal received」は上訴の受付時刻。「Uncertainty (ms)」は時刻の誤差。小数秒の差をミリ秒より細かい桁まで照合する。

| 期限の起点           | 確認するもの                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `FIXED TIME`         | 「Fixed time」と上訴の受付時刻を比較する                                                                            |
| `PERSONAL NOTICE`    | 申告者（`reportedByRef`）だけを宛先とした本人の受領（`RECEIVED`）を選ぶ。受領時刻から「Interval (seconds)」を数える |
| `BEFORE NEXT ACTION` | 原資料で申告と次の行為の順序を確認する。上訴受付時の証拠が示されなければ、担当役員が経過を調べる                    |

### 期限ちょうどの受付と時刻の誤差

固定の締切または本人への送達から計算するときの表示は次のとおりです。担当役員が適用条項と資料に基づき受理を判断します。

| 表示                          | 読み方                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| Within the stated time limit  | 誤差を含めても期限内                                                                           |
| After the stated time limit   | 誤差を含めても期限後                                                                           |
| Official time review required | 期限の前後を区別できない、時刻や誤差が不明、受領を確認できない、または規則が役員の判断を求める |

たとえば、締切と受付を同じ `12:10:00Z` とします。誤差が 0 なら、`INCLUSIVE` は期限内、`EXCLUSIVE` は期限後です。受付時刻に 1 ミリ秒の誤差があれば、担当役員に確認を求めます。本人の受領よりも上訴の受付が早かった可能性も調べてください。

## 受理の裁定と本案への付託

### 通常上訴を受理する

事務用 Node では、上訴（`APPEAL`）を担当し、`SET_ADMISSIBILITY` が認められた審査担当者や合議体が資料を確定します。`admissionReview` に申立人、資格の区分、確認した書類を記載します。原裁定に期限や[手数料](../node/FEES.md)の定めがあれば、それぞれの規程 ID と照合資料も示します。

受理理由と認定事実を記録し、発行後に[台帳への反映と送達](./DECISIONS.md)を確認します。本案の担当者は「Route admitted appeal for hearing」を選びます。「Admission decision」と「Merits authority policy」を照合し、付託理由を入力して確定してください。

### 通常上訴を認めない条項がある

通常上訴を認めない条項に基づいて受理不能とする提案は、「Ballot desk」で確認できます。委員は元の裁定 ID、認定した事実、理由、根拠条項を読んでから投票します。裁定の発行後、担当者が上訴案件に結果を適用すると、受理状態が「INADMISSIBLE」に変わります。申立人への送達は別に記録してください。上訴の受付番号と元の裁定は保持されます。

事務用 Node では上訴案件を対象とし、`deadlineDispositionId` に `null` を指定します。適用担当者には `admissibilityOwner` の設定が必要です。適用後の案件の版を `resultingRevision` に指定して記録し、適用確認と送達を済ませます。

未了の審査がなければ「Close inadmissible appeal」を選びます。「Separate clerical correction authority」に誤記更正の担当が示されているか確認し、窓口の有無も申立人に伝えてください。

## 差し戻して再審理する

1. 大会の `remandRule` で指定した合議体、根拠条項と前の裁定に関わった人の回避条件を確認する。
2. 本案の合議体が `SET_APPEAL_DISPOSITION` の `REMIT` に原裁定、新しい案件 ID、同じ範囲またはその一部、未解決の争点と証拠を記載する。
3. `appealDispositionOwner` を持つ担当者が適用を記録する。送達と適用確認の後、「Close resolved case」で上訴案件を終結する。
4. 受付担当者が指定の ID と範囲で再審理の案件を登録し、`remandDecisionId` に差し戻しの裁定 ID を指定する。担当者は「Remitted issues」で原裁定と争点を照合する。

新しい合議体で[証拠の確定と投票](./HEARINGS.md#審理資料と裁定案を確定する)を行います。以前の裁定、投票、受付と送達の記録は残ります。

## 上訴中の作業を停止・解除する

「Automatic stay on filing」で申告時の扱いを確認します。「None」の場合、受付だけで元の裁定の効力は変わりません。手作業の一部を停止する場合は次の手続を使います。

1. 事務用 Node で上訴を登録後、`stayScopePolicyId` に従い別の `OTHER` 案件を開く。対象は元の裁定 ID と現在の `decision-status.statusRevision`。
2. `SET_STAY` に `decisionId`、`appealCaseId`、対象の `effectIds` を示す。明示的な解除が必要な場合は `STAY` と `expiresAt: null` を指定する。
3. 裁定後、`stayOwner` を持つ役員が資料と次の状態の版を指定し、`APPLIED` を記録する。`stayedEffectIds` にある作業は保留し、ほかの作業を照合する。
4. 解除には別の裁定で `LIFT`、元の停止命令の裁定 ID（`stayOrderId`）、解除する作業を指定する。ほかの停止命令もある作業は、その解除まで保留する。

停止と解除の案件は、それぞれ適用確認と送達を済ませてから「Close resolved case」で終結します。

## 誤記更正と裁定の再審査

送達した裁定の JSON 写しで認定事実や理由を誤って転記した場合は、更正権限を持つ役員が原本と照合し、同じ受取人へ正しい写しを発送します。事務用 Node の `RecordDecisionNotice` に元の通知 ID、更正権限の規則と版、訂正した欄、理由を入力してください。「Notice evidence」で元の通知と訂正箇所を確認できます。正しい写しの受領は、発送とは別に記録してください。裁定の内容を変える申立ては、元の規則が定める再審査窓口で扱います。

発行済みの裁定を再審査するときは、元の規則にある `reconsiderationAuthorityPolicyId` で担当役員を確認します。

1. 「Reconsideration」で案件を登録する。元の案件の現在の版を対象に、`AUTHORIZE_RECONSIDERATION` で裁定 ID と許可範囲のダイジェストを示す。
2. 担当役員が「Ballot desk」で提案を確認して許可を発行する。`reconsiderationOwner` を持つ担当者が適用を記録し、確認を受ける。
3. 元の手続で追加資料を含む証拠を確定する。`expectedDecisionHeadId` に元の裁定を指定し、前の裁定と許可の根拠を示した新しい裁定を発行する。

会場では署名付きの履歴を確認して[訂正版を提出](../node/SUBMISSIONS.md#裁定を反映した会場成績を提出する)します。旧裁定、送達記録と公表済みの成績は引き続き閲覧できます。
