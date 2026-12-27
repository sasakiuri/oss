---
description: Director で外部機関の確認票が必要な種目、原本の保存、JSON の形式、認証担当者の操作と、成績冊子の配布制限を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 300m の参考表示と公表の確認票

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

掲示板に「Reference results only」、印刷物に「REFERENCE RESULTS ONLY」と表示されている間は、成績と原資料を照合できます。公式結果として配布しないでください。

## 種目とラウンドを確認する

[登録済みの競技種別](../common/COMPETITION_TYPES.md#50m300m-ライフルと-50m-ピストル)のうち、次の 6 種別は公表前に外部機関の確認が必要です。判定には種目コードを使います。表示名の変更では条件は変わりません。

| 区分        | 種目コード                                                                 | 公表の扱い                                                         |
| ----------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 予選        | `R300_3P60`、`R300_PR60`、`R300_STD60`                                     | 公式公表前に外部機関の確認票を登録し、通常の承認と公表手続を進める |
| Elimination | `R300_3P60_ELIMINATION`、`R300_PR60_ELIMINATION`、`R300_STD60_ELIMINATION` | 種目別の設定を編集できないため参考表示のまま                       |

**成績冊子の認証には別の制限があります。** 上記の種目の結果を含む冊子は、個別の公表条件を満たしていても公式認証できません。

## 同じ審査案件に原本を保存する

1. 外部機関から公表を認める決定と根拠資料を受け取る。該当する大会・種目に結び付けた[標的調査の案件](./OPERATIONS.md#ファイルを保管し判定を残す)で「Stored evidence files」を開く。
2. 「Choose and import original file」で決定の原本と、製品版、競技規則、機器、入力精度の確認資料を保存する。保管記録と原本の SHA-256 を照合する。
3. 同じ案件に次の JSON 形式の確認票を取り込む。確認票自身を根拠資料には指定できない。確認票の「File ID」を控えて案件を終結する。

### 確認票の記入例

次は形式を示す例です。大会、種目、版、発行機関や原本を実際の記録と照合し、例の値を置き換えてください。大会と種目は UUID、日時は時差を含む ISO 8601、SHA-256 は接頭辞を付けずに小文字の 16 進数 64 桁で記載します。

```json
{
  "format": "saika-profile-publication-review-v1",
  "purpose": "RESULT_PUBLICATION",
  "championshipId": "1954ec62-6be7-47bc-9059-df8f7be0e7b5",
  "eventId": "904dc31a-73a2-41ee-9b67-18f18b02e901",
  "eventCode": "R300_PR60",
  "resultScope": "QUALIFICATION",
  "directorVersion": "0.4.3",
  "rulePackFingerprint": "93863723fc68d77ed01d9c2d42617ecf5e4e574d6df64014a5f34dbaaf86d421",
  "issuingAuthority": "Example review office",
  "decisionReference": "EXAMPLE-01",
  "decisionOriginalSha256": "86ae35d58a6aa3b5742df94ef9d7162219f0106a911ae1954c1f0604aaec805d",
  "examinedAt": "2026-12-01T10:00:00+09:00",
  "equipmentModel": "Example model",
  "equipmentRevision": "A",
  "inputDefinition": "Example 300m input specification, revision 1",
  "findings": {
    "softwareEdition": {
      "outcome": "VERIFIED",
      "originalSha256": "240e471cabe62db7f8ffc3f6fbf5a851416abc204bfe9f633a147686ed492935"
    },
    "eventRules": {
      "outcome": "VERIFIED",
      "originalSha256": "3a729522af7f091314c4dc8e6356a3f24759f9fc158916b054ca75716eefc92b"
    },
    "equipment": {
      "outcome": "VERIFIED",
      "originalSha256": "1c09f5a7f47df2ee11dac3abd4010d9b70fb62c46446fd0c872c67a37609a52d"
    },
    "inputPrecision": {
      "outcome": "VERIFIED",
      "originalSha256": "7a54b91709686cfdd582e1821cf1d422b016d80c285db5ed9b9538ca7ecdd43a"
    }
  }
}
```

`rulePackFingerprint` には対象種目で使った Rule Pack のフィンガープリントを指定します。`findings` には製品版、大会規則、機器、入力精度の確認結果とそれぞれの原本の SHA-256 が必要です。審査が完了し、確認できた項目にのみ `VERIFIED` を記入してください。

## 予選の公表条件に登録する

担当者は [RTS Jury の役割](./OPERATIONS.md#操作権限と役員の役割) と、本人のアカウントにひも付いた大会の認証担当の任命（技術代表またはジュリー委員長）を確認します。

1. 本人がサインインし、「Results」→「RTS verification」→「Event review settings」を開く。
2. 「External profile review file ID」に確認票のファイル ID を入力する。案件 ID や SHA-256 とは異なる。
3. 担当者と理由を入力し、「Save event settings」で保存する。「Event setting history」で「Profile review file」の ID を確認する。
4. [成績の承認と公表](./RESULTS.md#結果を確認して公表する)に進む。設定の変更後は一覧を再承認し、暫定掲示済みなら訂正版の掲示も記録する。

## 参考表示が続くとき

- 確認票と原本を別の案件に分けていないか、原本のバイト列が保管記録と一致するかを調べる。
- 大会 ID、種目 ID、種目コード、成績区分、Director の版、Rule Pack の指紋を照合する。起動中の製品版と異なる確認票は使えない。
- 案件を再開すると登録時の終結記録と一致しなくなる。再度閉じただけでは以前の確認は復活しない。公表済みの場合は「Publication review required」を確認する。

要確認の資料を含む[成績冊子](./RESULTS_BOOK.md#冊子の公開状態を確認する)は公式配布を止めます。認証時の PDF は保管用に出力できます。
