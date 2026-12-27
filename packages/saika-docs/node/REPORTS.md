---
description: 技術代表・ジュリー委員長の報告、事案報告、抗議・上訴簿を作成します。原本の保存、送付と受領の記録、内容の変更時の手順を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 閉会後に役員報告を提出する

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

[大会で採用した手続](./AUTHORITY.md)の `reportPolicies` を使います。宛先、根拠条項、範囲、対象の案件区分、送付経路を確認します。提出期限は期限規則の ID で指定し、指定がなければ `null` とします。

## 報告の種類と作成権限

| `reportKind`      | 報告書                                           |
| ----------------- | ------------------------------------------------ |
| `TD`              | 技術代表の報告                                   |
| `JURY_CHAIR`      | ジュリー委員長の報告                             |
| `INCIDENT`        | 事案報告。作成者の役職は `authorRole` で指定     |
| `APPEAL_REGISTER` | 抗議・上訴簿。作成者の役職は `authorRole` で指定 |

[`report-official`](./ENROLLMENT.md#権限と担当範囲) に本人の ID、任命 ID と世代を登録します。対象範囲と役職、作成の `GenerateOfficialsReport`、送付・受領の `RecordReportDispatch` を照合します。

事案報告には、申告された事実、発生・申告・受付の時刻、提出された資料への参照が載ります。抗議・上訴簿では、各案件の受付番号、受付時刻、台帳への入力時刻、申告方法を確認できます。上訴の対象として申立人が示した裁定も確認できます。

## 対象と内容を照合する

役員は `GET /api/v3/report-inputs/{policyId}` で、自分の報告に含まれる受付番号、裁定、通知、付託先、未了事項を確認します。

一部の種目を中止した大会では、案件ごとの種目 ID と裁定の版を照合し、どの種目の結果が有効かを確認します。古い報告書で案件の範囲が省略されている場合は、受付原本を参照してください。

担当範囲を絞るときは、`scope` の JSON を URL エンコードし、クエリの `scope` に指定します。対象となるのは指定した区分で、この範囲に含まれる案件です。宛先、適用規則、案件の版、未了事項を確認して `cutDigest` を控えます。

## 報告書を作成して原本を保存する

1. `GenerateOfficialsReport` の対象と `reportId` に新しい報告 ID を指定する。`recipientPolicyId`、`scope`、`reportKind` と確認済みの `cutDigest` を記載する。
2. [コマンドを送信](./ENROLLMENT.md#接続先と操作の可否を確認する)し、返されたジョブの `resultRef` で `officials-reports` の報告書を開く。
3. `GET /api/v3/resources/officials-reports/{id}/document` で UTF-8 の JSON 原本を保存する。保存したバイト列の SHA-256 を `artifactDigest` と照合する。

| エラー                    | 対応                                                                        |
| ------------------------- | --------------------------------------------------------------------------- |
| `REPORT_MANDATE_REQUIRED` | 役職・任命の世代・担当範囲と対象の操作を確認する                            |
| `REPORT_CUT_CHANGED`      | `report-inputs` を読み直し、変更を確認してから新しい `cutDigest` を使う     |
| `REPORT_POLICY_MISMATCH`  | 手続に登録した報告の種類と作成要求を照合する                                |
| `REPORT_ALREADY_RECORDED` | その ID で作成済みの内容を調べ、別の報告には新しい ID を使う                |
| `REPORT_STORAGE_CRITICAL` | [台帳の保存容量](./RESULTS.md#容量不足や再起動の後)を回復してから作成し直す |

## 送付と受領を別々に記録する

採用した方法で宛先に確認済みの原本を送ります。証跡は同じアカウントと範囲の `evidence-submitter` で保存します。両方の記録で `RecordReportDispatch` の対象を報告 ID とし、`reportId`、`artifactDigest`、`recipient` と `channel` を指定します。

| 記録の時点       | `dispatchId`         | `dispatchEvidence` | `receivedEvidence` | 保存後の状態       |
| ---------------- | -------------------- | ------------------ | ------------------ | ------------------ |
| 送付した         | 省略                 | 送付の証跡         | 空の配列           | `DISPATCHED`       |
| 受領連絡が届いた | 送付記録の `entryId` | 空の配列           | 受領の証跡         | `RECEIPT_RECORDED` |

`REPORT_DISPATCH_MISMATCH` では原本のダイジェストと宛先、許可された経路、元の送付記録を確認します。`REPORT_DISPATCH_EVIDENCE_REQUIRED` では、今回の操作に対応する側だけに証跡を指定したか確認してください。

それぞれの記録の参照先を控え、[事務局の引き継ぎ](./CLOSEOUT.md)で送付済みの原本と未確認の受領を区別します。
