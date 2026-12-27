---
description: Final placement review での順位の確認、同点者の追加成績原票、訂正と撤回、RESULTS ARE FINAL の宣言を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 決勝の順位審査と最終宣言

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

競技進行中の[順位判定とシュートオフ](./OPERATIONS.md#順位判定とシュートオフ)を終えたら、種目の「Results」で成績を確認します。決勝では予選の暫定掲示や得点抗議の受付期間を使いません。

## 順位を審査する

得点修正や失格などの区分変更で順位の確認が必要な場合は「Review placements」を開きます。「A current placement review is required.」と表示されたら、現在の採点内容に対する審査を記録してください。

1. 「Scoring snapshot」で対象の版を確認する。「Explicit placements」で元の順位と審査後の「Reviewed rank」を照合する。
2. 失格などの区分が付いた成績を除き、各選手に 1 つずつ、重複しない正の整数で順位を入力する。同点に対する追加成績の原票がある場合は、下記の手順で読み込む。
3. 「ISSF rule reference」に根拠条項、「Official / Jury member」に担当者、「Review statement」に判断の内容を入力する。
4. 「Record placement review」を押し、「Review history」で順位と記録者を確認する。以前の審査が有効な場合は「Record amended placements」で改訂を記録する。

「Restore source ranks」は入力中の順位を元に戻し、追加原票の選択を解除します。記録を撤回するには「Revoke current review」で理由と担当者を入力し、「Append revocation」を押します。撤回前の審査は履歴に残ります。

## 同点者の追加成績を取り込む

同じ種目と競技で終了した、通常合計の等しい 2 人以上を対象にします。たとえば元の順位が 1 位と 2 位なら、この 2 つの順位をそれぞれ 1 回ずつ使います。追加成績は通常合計に加算しません。

1. 対象種目の[調査案件に JSON 原票を保管](./OPERATIONS.md#ファイルを保管し判定を残す)する。
2. 「Review placements」で担当者を入力し、「Supplementary returns」を開く。「Event evidence original」で原票を選び、「File supplementary return」を押す。
3. 「Return used for this review」を確認する。登録済みの原票を使う場合は一覧から選ぶ。条項と原票の順位が入力欄に反映される。
4. 「Original SHA-256」と原票を照合する。各選手の「Supplementary scores」と「Place」、対象外の選手の順位を確認してから審査を記録する。

### 追加原票の JSON 例

次は `AR60_FINAL` の同点者 2 人を扱う記入例です。ID、Rule Pack、根拠条項と得点には実際の資料の値を使います。

```json
{
  "format": "saika-final-placing-return-v1",
  "receiptId": "4545fa86-e4ec-42cb-bdf6-f36a33a467ad",
  "eventId": "d5f2cfde-0fa8-4c1f-8d61-a5cd9120666e",
  "sourceCompetitionId": "f32db825-0862-4471-b665-11165db0efa2",
  "rulePack": {
    "id": "ISSF:2026:AR60_FINAL:FINAL",
    "schemaVersion": 1,
    "fingerprint": {
      "algorithm": "SHA-256",
      "value": "0def43d783a949a2eb54f18ec9703f7cf61ae8f11479b10a097681b6fcb8b4fa"
    }
  },
  "ruleReference": "Example final tie procedure, clause 1",
  "rows": [
    {
      "resultId": "7fcce9d3-1bb7-4e8e-a30c-0ff0bac6abb6",
      "participantId": "example-a",
      "rank": 2,
      "ordinaryTotal": 249.0,
      "supplementalScoresX10": [103, 101]
    },
    {
      "resultId": "dac40a15-a125-47a0-b864-d3f0d9519bf6",
      "participantId": "example-b",
      "rank": 1,
      "ordinaryTotal": 249.0,
      "supplementalScoresX10": [103, 106]
    }
  ]
}
```

- `receiptId`、`eventId`、`sourceCompetitionId`、各 `resultId` は UUID。`participantId` は対応する成績の参加者 ID。
- `rulePack` は登録済みの種目と同じ ID、スキーマ版、フィンガープリント。`ruleReference` は 1〜100 文字。
- `ordinaryTotal` は通常の点数。`supplementalScoresX10` は追加成績を 10 倍した非負整数の配列。例の `[103, 106]` は 10.3 点、10.6 点を表す。

### 登録や審査に失敗したら

| 状況                     | 確認する内容                                                                     |
| ------------------------ | -------------------------------------------------------------------------------- |
| 同じ受付 ID が登録済み   | 同じ原本と採点版での再試行は既存記録を使う。異なる原本や版では同じ ID を使えない |
| 原票と成績が一致しない   | 対象種目、競技、規則の版、成績 ID、参加者、通常合計と順位の組合せを確認する      |
| 順位や条項が原票と異なる | 原票に記載した順位と条項を照合する。ほかの選手は取り込み前の順位を維持する       |
| Final scoring changed    | 成績を読み直して再審査する。前の採点版を対象にした原票は使えない                 |

## 最終宣言を記録する

ビームの個人決勝は [RTS の承認条件](./RESULTS.md#rts-照合と承認を記録する) を満たせないため、以下の宣言を記録できません。

1. [RTS 照合と承認](./RESULTS.md#rts-照合と承認を記録する) を済ませる。決勝結果と同じ版への承認が必要。
2. 「Results final」で「Declaration blockers」を確認する。決勝の即時抗議に対するジュリーの裁定と、成績処理・順位・表示名・国名を確認し、両方の項目にチェックを入れる。
3. 「CRO / responsible official」と「Declaration statement」に担当者と宣言内容を入力し、「Declare RESULTS ARE FINAL」を押す。
4. 「RESULTS ARE FINAL」の宣言者、日時と内容を確認する。[決勝の号令](./OPERATIONS.md#決勝の号令を進める)から宣言した場合も、この記録を確認する。

宣言済みの場合は同じ種目に再度宣言できません。成績や承認が変わった場合や、公表を保留する問題が生じた場合は、元の記録を残して大会の訂正手続に従ってください。
