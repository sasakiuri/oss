---
description: Director の Record claims and verification で世界記録・オリンピック記録の種別を選び、技術代表の確認から認定・却下・無効化までを記録します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 新記録・タイ記録の申請と認定

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

大会の「Championship records」→「Results Book」→「2. Record claims and verification」を開きます。対象は [公式に公表した成績](./RESULTS.md#結果を確認して公表する) です。記録の成立や認定は、権限者の判断に従って記入してください。

## 申請する成績を選ぶ

「Officially published result」で種目、個人・団体、選手や団体の名前、得点、参加区分を確認します。対象は現在の公式成績で順位が付き、失格などの区分がない `COMPETING` の成績です。

3 人制団体の予選では、次の条件も確認します。

- 団体の ID、名称、所属国、順位と合計点があり、団体順位の対象になっている。
- 異なる 3 人に氏名・姓、所属国、性別と個人得点があり、全員の所属国は団体と一致する。性別は全員同じで、未指定の選手がいない。
- 全員が `COMPETING` で失格などの区分がなく、3 人の得点の合計が団体得点と一致する。

成績が候補にないときは、[団体の構成と個人成績](./RESULTS.md#団体成績を確認する)、公表した版とその後の訂正を確認してください。

## 記録コードを選ぶ

「ISSF record result basis」と「Record code」を組み合わせます。`WR` は世界記録、`WRJ` はジュニア世界記録、`OR` はオリンピック記録です。`Q` は予選・選抜の合計、先頭の `E` はタイ記録を表します。

| ISSF record result basis                      | 対象                                                                 | 新記録               | タイ記録                |
| --------------------------------------------- | -------------------------------------------------------------------- | -------------------- | ----------------------- |
| Qualification / Elimination total             | 予選・選抜の合計                                                     | `QWR`、`QWRJ`、`QOR` | `EQWR`、`EQWRJ`、`EQOR` |
| Final result                                  | 決勝成績                                                             | `WR`、`WRJ`、`OR`    | `EWR`、`EWRJ`、`EOR`    |
| Recognized non-Olympic event total (no Final) | 決勝のない公認の非オリンピック種目。予選側に保存された種目全体の合計 | `WR`、`WRJ`          | `EWR`、`EWRJ`           |

1. 「Reference record score」に比較する記録を点数で入力する。0.1 点単位で比較する。基準が 620.0 点なら、620.1 点は新記録、620.0 点はタイ記録の候補。下回った場合は申請できない。
2. オリンピック記録の 4 コードでは、大会がオリンピックであることを確認し「Confirm this competition is the Olympic Games」にチェックを付ける。
3. 「Claimed by」と「Achieved at」に申請者と達成日時を入力し「Create record claim」を押す。作成直後は `DRAFT` で、記録の認定前。

同じ公表成績の同じ版と記録コードに、無効化されていない申請があれば重ねて作成できません。却下された申請を再検討するときは「Reopen」を使います。

## 技術代表の確認から認定まで

各操作の前に「Action statement」に判断理由と資料の参照を記入します。「TD confirm」以外では「Actor for other actions」に担当者名を入力します。

| 現在の状態     | 操作              | 確認・記録すること                                                                                                | 操作後         |
| -------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------- | -------------- |
| `DRAFT`        | TD confirm        | 「Technical Delegate for confirmation」で任命済みの技術代表を選ぶ。会場、参加資格、用具検査、規則などの確認を記録 | `TD_CONFIRMED` |
| `TD_CONFIRMED` | Record submission | 実際の提出先と提出の控え                                                                                          | `SUBMITTED`    |
| `SUBMITTED`    | Verify            | 技術委員会の認定内容と「Technical Committee reference」に決定書の参照                                             | `VERIFIED`     |
| `SUBMITTED`    | Reject            | 却下の決定と理由                                                                                                  | `REJECTED`     |
| `REJECTED`     | Reopen            | 再審査の根拠。技術代表の確認からやり直す                                                                          | `DRAFT`        |
| `VOID` 以外    | Void              | 無効化の理由。認定済みなら「Technical Committee reference」に正式な訂正・撤回の参照が必須                         | `VOID`         |

「Claim history」で記録者、日時、確認文と参照を確認します。認定済みの申請に対する操作は無効化だけです。無効化した申請は再開できません。

## 冊子に載らない場合

[成績冊子](./RESULTS.md#成績冊子と証拠資料を保存する) に載るのは、現在の公式成績と一致する `VERIFIED` の記録です。`DRAFT`、`TD_CONFIRMED`、`SUBMITTED` の申請があると冊子の認証は保留されます。

「Review the current Official result」が出たら、公表版、得点、参加資格、氏名や団体の構成などを申請当時と照合します。認定済みでも一致しなければ、新しい冊子の記録一覧から外れ、その版は認証できません。過去の認定内容は申請履歴と当時の認証済み冊子で確認できます。
