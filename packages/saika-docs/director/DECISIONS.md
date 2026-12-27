---
description: Ballot desk の Decision effects と Decision service の読み方、事務用 Node での適用確認と送達記録、写しの交付と取下げ後の終結を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 裁定の適用・送達と案件の終結

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

[審理と投票](./HEARINGS.md)の後、「Ballot desk」→「Manage assigned cases」で案件を開きます。裁定の発行、実際の処理、相手への送達、案件の終結はそれぞれ記録します。

| 表示             | 確認する内容                                       |
| ---------------- | -------------------------------------------------- |
| Issued decision  | 発行済みの裁定 ID。受付番号、案件の版と照合する    |
| Decision effects | 指示された作業と適用の確認状況                     |
| Decision service | 相手への送達状況。発送だけでは全員の受領にならない |

事務用 Node では担当者の [接続設定と権限](../node/ENROLLMENT.md) を確認します。現在の任命が操作と対象を含む必要があります。処理ごとに根拠資料、担当者、日時と返された参照先を残します。

## 指示した作業を確認する

出場記録の変更は[会場成績の訂正](../node/SUBMISSIONS.md#裁定を反映した会場成績を提出する)、上訴や差し戻しは[上訴の手続](./APPEALS.md)で扱います。議事録の追補など、手作業の指示は次のように確認します。

### Manual reconciliation required

1. 裁定案の `MANUAL_OUTCOME_ONLY` には作業内容とアップロードした証拠を記載し、`automaticApplication` に `false` を指定する。担当者は「Manual outcome」で内容を照合する。
2. `manualOutcomeOwner` にこの Node の ID と世代を指定する。任命された担当者が作業ごとに `RecordDecisionApplication` を記録する。`applicationRevision` は作業ごとに `"1"` から始め、報告のたびに 1 つ進める。
3. 適用確認の担当者がすべての作業の `APPLIED` の記録 ID を指定し、`ConfirmDecisionApplication` を送る。案件を開き直して「Decision effects」が「applied」に変わったか確認する。

| 状況                       | 作業ごとの状態                          | `resultingRevision`    |
| -------------------------- | --------------------------------------- | ---------------------- |
| 受け取った、保存した       | `RECEIVED`、`STORED`                    | `null`                 |
| 結果不明、拒否、対象外     | `UNKNOWN`、`REJECTED`、`NOT_APPLICABLE` | `null`                 |
| 原資料と実施結果を照合した | `APPLIED`                               | 裁定の発行後の案件の版 |

`APPLIED` には証拠を `evidenceRefs` で示します。`manualReconciliation` に本人の `personId`、確認時刻 `observedAt`、確認内容を記録します。作業に[停止命令](./APPEALS.md#上訴中の作業を停止解除する)があれば、解除と適用記録を照合してください。

## 送達の発送と受領を照合する

担当の書記または規則で指定された役職の人に `RecordDecisionNotice` の任命が必要です。裁定発行時の送達規則で指定した申告者、代理人、資料を提出した当事者を確認します。

### 事実ごとに通知を記録する

`RecordDecisionNotice` の `service` に、事実の種類、裁定の版とダイジェスト、記録者の任命 ID と世代を指定します。通知ごとに経路、宛先、発生時刻、根拠資料を記録します。

| `service.event` | 保存する内容                                                   |
| --------------- | -------------------------------------------------------------- |
| `DISPATCHED`    | 発送。通信の到達確認は発送の資料として扱う                     |
| `RECEIVED`      | 受領。受取人を 1 人に絞り、同じ人を `receivedByRef` に指定する |
| `REFUSED`       | 受取拒否。受領とは区別して証拠を残す                           |
| `UNDELIVERABLE` | 送達不能。対象と経路を調べ、証拠を残す                         |

発送以外は `NOTICE_PROOF` または `SIGNED_MINUTES` が必要です。代理人の受領を本人への送達とみなせるかは役員が判断します。元の発送に結び付けるには `sourceNoticeId` と、同じ経路、目的、送達内容を指定します。

裁定を別形式にした写しは、その原本を保管して `servedContentDigest` に写しのダイジェストを指定します。`copyVerificationRefs` に裁定との対応を確認した別の証拠を示します。誤って転記した場合は[誤記更正](./APPEALS.md#誤記更正と裁定の再審査)を確認してください。

裁定の送達や手作業での適用確認を記録するときは、原資料の UTC 時刻を小数秒まで照合してください。事務用 Node では、同じミリ秒内でも時刻の前後が区別されます。受領や訂正版の発送を元の通知に関連付ける場合、元の通知の発送時刻より早い時刻は指定できません。適用を確認した時刻には、裁定の発行時刻以降の値を指定してください。

### 宛先ごとの受領を確かめる

`notices` に記録者、記帳時刻、期限審査の扱いが残ります。`decision-status` の `noticeIds` と `pendingNoticeRecipientRefs` で未受領の宛先を調べます。再発送しても以前の記録は残り、再発送だけで期限の計算は始まりません。

| Decision service          | 対応                                                       |
| ------------------------- | ---------------------------------------------------------- |
| recipient review required | 宛先の決め方と当事者の情報を確認する                       |
| pending                   | 必要な受領を確認できていない。発送記録と送達資料を照合する |
| partially received        | 一部だけ受領済み。未受領の人を確認する                     |
| recipients confirmed      | 必要な人全員が受領済み。適用や上訴の状態も調べる           |

## 書類の写しを別の窓口で交付する

一時的な変更には手作業の指示を 1 件使います。`officeCopyDeliveryRule` の根拠条項を規則、裁定案、`payload.officeCopyDelivery.ruleRef` で照合します。

1. 元の窓口と変更先、対象期間、受取人への影響と再確認の条件を記載する。`changeDigest` はそれ自体を除いた変更項目に提案の `scope` を加え、v3 の正規化形式で求めた SHA-256。
2. 発行後は「Manage assigned cases」で案件を開き、「Copy collection point」と「At last load」を確認する。「Reload case」で読み直す。
3. 指定された受取人全員の受領と必要な是正確認が済んでから、承認期間内に交付する。UTC の `validFrom` を含み、`validUntil` を含まない。
4. 交付後は証拠と実際の交付時刻を添えて適用を記録する。期限後の報告でも交付時刻は上記の条件を満たす必要がある。

| 表示                                     | 状況                                   |
| ---------------------------------------- | -------------------------------------- |
| scheduled / awaiting notice              | 開始前、または必要な送達の確認待ち     |
| review required                          | 裁定の有効性や停止状態を確認する       |
| correction required / correction overdue | 是正の確認待ち、または是正期限を過ぎた |
| within approved period / expired         | 承認期間内、または承認期間が終了した   |

### 検査で是正を求められた場合

裁定案の `correction` に初回の所見のダイジェスト、担当者、是正報告の案件 ID と期限を記載します。担当者は指定の案件に所見、発行済み裁定の正規化 JSON と完了報告書を添付します。

任命された検査者は期限までに `STORED` の `officeCopyInspection` で確認を記録します。検査者の ID、確認時刻、完了報告と確認資料の別々のダイジェストを示します。交付の記録には次の版を使ってください。

## 案件を終結する

照合と送達が済んだら「Close resolved case」を選びます。終結理由を入力して「Review operation」を押し、裁定と送達記録を確かめてから「Confirm operation」を押してください。未処理の上訴や期限の確認が残っている場合、または照合後に資料が追加された場合は終結できません。終結した案件には、担当者、理由、照合と送達の記録が残ります。

### 取下げを認めた場合

申告の取下げを審理するときは、元の受付にある申出の ID と、申出人の ID を確認してください。大会が採用した手続で取下げを認める場合は、権限のある役員が裁定案に申出と根拠条項を記載します。裁定の適用と本人への通知を確認し、上訴などの未了事項がなければ、「Ballot desk」で「Close after accepted withdrawal」を選びます。終結後も元の受付、申出、裁定を照合できます。

外部機関に引き継ぐときは[紹介と引き継ぎ](./OPERATIONS.md#案件を関連付けて外部機関に引き継ぐ)に従い、残った作業も記録します。
