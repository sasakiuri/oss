---
description: 事務局・他会場・紙の台帳について受付範囲を記録し、担当者交代や追加申告の後に再確認します。成績を作成できない原因別の対処も説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 受付窓口の締めと成績作成前の確認

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

どの窓口で、どの番号まで申告を確認したかを事務用 Node に記録します。登録担当者（`authority-registrar`）が窓口ごとの確認をまとめ、成績担当者（`candidate-preparer`）が候補の作成前に照合します。

## 受付窓口と範囲を登録する

[Node の設定](./README.md#nodejson-を作る)の `receiptDeskRegisters` に、受付範囲 `scope` と窓口の配列 `desks` を組にして登録します。各範囲内で `deskId` と窓口名 `channel` が重複しないようにします。窓口名の前後に空白を入れないでください。

| `source` | `deskId` と `storeEpoch`                      | 記録の位置                             |
| -------- | --------------------------------------------- | -------------------------------------- |
| `LOCAL`  | この Node の `nodeId` と `ownerEpoch`         | 本部の新規案件と不服申立てを数える連番 |
| `VENUE`  | [受信を許可した会場](./VENUES.md)の ID と世代 | 相手から連続して保存した台帳の連番     |
| `PAPER`  | 紙窓口の ID と台帳の世代                      | 署名付きの確認書と照合した紙台帳の位置 |

次は大会全体で本部と紙窓口を使う場合の `receiptDeskRegisters` の 1 要素です。ID は大会と端末に合わせて置き換えます。成績の `scopeId` はほかの範囲と重複しない値にしてください。

```json
{
  "scopeId": "51a4f030-0681-4d1b-8bb0-d142c75d8709",
  "scope": {
    "meetId": "4cf8b946-5558-460e-bb8e-eb585bfe69ef",
    "coverage": "MEET",
    "eventIds": [],
    "roundIds": [],
    "cellIds": [],
    "attemptIds": []
  },
  "desks": [
    {
      "deskId": "25bd4f9b-18c7-419a-9dbe-accd7b7fd893",
      "storeEpoch": "307f6f77-e610-4274-b741-35f1bfb5d304",
      "channel": "Office",
      "source": "LOCAL"
    },
    {
      "deskId": "f634b143-cc3e-4e52-bc12-e66cb20b1971",
      "storeEpoch": "8fe8a611-7cb3-40a2-8213-e61b51976202",
      "channel": "Annex",
      "source": "PAPER"
    }
  ]
}
```

## 登録担当者が確認を記録する

大会の登録担当者は窓口を閉じた役員の確認書と紙台帳を集め、事務用 Node の配布物で受付範囲を記録します。登録した窓口と電子台帳の位置を確認するには、次のコマンドを使います。

`scope.json` には上の例の `scope` の中身だけを保存します。`inputs` で現状を調べ、次の手順で確認書とコマンドを準備してから `confirm` を実行します。発行された `coverageId` を控え、`review` で記録を読み返します。

```sh
node packages/saika-node/src/receipt-coverage-desk.mjs inputs --registrar registrar.json --scope scope.json
node packages/saika-node/src/receipt-coverage-desk.mjs confirm --registrar registrar.json --command confirmation.json
node packages/saika-node/src/receipt-coverage-desk.mjs review --registrar registrar.json --coverage COVERAGE_UUID
```

### 確認書とコマンドを用意する

1. `inputs` で窓口ごとの ID、世代、台帳の位置と `deskRegisterDigest` を照合する。
2. `ConfirmReceiptCoverage` の対象に新しい `coverageId` を指定する。未確認の窓口は `unknownChannels` に残す。途中の位置と未確認の窓口名は同時に記録できる。
3. `coverageDigest` は、この項目を除いた確認内容を規定の JSON 形式にそろえ、SHA-256 を求めて `sha256:` を付ける。
4. 承認には `deskRegisterDigest` と、位置を確認した窓口ごとの `deskAttestations` を添える。締めの UTC 時刻 `closedAt` に有効な任命、役員、署名付き資料を照合する。

[確認書と承認の仕様](../../saika-node/README.md#confirm-coverage-of-receiving-desks)に従い、根拠資料は登録担当者のアカウントで該当範囲に保存します。

### 紙の原票に未入力分があるとき

紙台帳の `paperRegisterDigest` と `paperReceipts` を添えます。`sourceReceiptNumber` に受付番号、`caseId` に転記した案件 ID を指定します。未入力なら `caseId` を `null` にします。確認済みで 0 件なら空の配列にします。

紙の受付票が未入力なら、その番号を控え、窓口名を `unknownChannels` に残してください。担当者が交代しても、未入力の番号は台帳に残ります。窓口の受付票をすべて入力したと報告するには、残っている番号ごとに案件 ID を示してください。

同じ窓口・世代では、確認時刻も台帳の位置も前回より戻せません。担当者や台帳が替わった場合も、未入力分の突き合わせが終わるまで窓口名を残します。

## 追加の申告と再確認

同じ窓口で複数の種目を受け付ける場合、`review` の `SCOPE_UNCHANGED` は、確認後に届いた申告がすべて対象範囲の外だったことを示します。確認時の受付番号と現在の受付番号はどちらも表示されます。対象種目に関係する申告が届いたら、その種目の受付を再確認してください。大会全体を対象とする申告は各種目の確認にも影響します。

`review` の `PAPER_ATTESTED` は、紙台帳を確認した時点の記録です。同じ受付範囲で別の確認を記録すると、以前の紙台帳の表示は `CHANGED` になります。`CHANGED` と表示された窓口では、元の記録を残し、現在の台帳と照合してください。後から届いた申告は元の受領時刻で入力し、あらためて受付範囲を確認します。申告の受理や成績の公表は、それぞれの担当者が判断します。

`MATCHED` は確認時と現在の位置が一致した状態です。会場から連番の記録が未着で、役員が位置 `0` を確認した場合は `ATTESTED_ZERO` と表示されます。確認を更新するときは新しい ID を使います。

## 成績担当者が候補作成前に照合する

最終成績の候補を準備する担当者は、別端末から受付状況を確認できます。管理者は対象の受付範囲に成績の `scopeId` を設定し、登録担当者が窓口を再確認します。候補の担当者には、その `scopeId` と `inputs` に表示された `scopeDigest` を指定して `candidate-preparer` の権限を付与してください。

```sh
node packages/saika-node/src/receipt-coverage-desk.mjs candidate --preparer preparer.json --scope-id RESULT_SCOPE_UUID
node packages/saika-node/src/receipt-coverage-desk.mjs candidate --preparer preparer.json --command create-candidate.json
```

最初の例は最新の受付確認 ID を照会します。次の例は `CreateResultCandidate` の `scopeId` と `caseCoverageId` を台帳と照合します。いずれも読み取り専用です。

照合できれば `dependency.kind` に `CASE_COVERAGE` が返ります。候補の作成、案件の判断、公表の承認は別の手続です。`blockers` に以下の理由があれば、終了コードは `2`、`dependency` は `null` です。

| `blockers`                              | 次の操作                                                 |
| --------------------------------------- | -------------------------------------------------------- |
| `NO_CONFIRMATION`、`DESK_UNCONFIRMED`   | 対象範囲と窓口の確認を依頼する                           |
| `REGISTER_CHANGED`、`DESK_CHANGED`      | 登録内容と現在位置を照合し、登録担当者に再確認を依頼する |
| `UNKNOWN_CHANNELS`、`PAPER_OUTSTANDING` | 未確認の窓口と紙の未入力番号を照合する                   |
| `DESK_GAP`、`DESK_HELD`                 | [会場間の同期](./VENUES.md)で欠番や保留を確認する        |
| `COVERAGE_CHANGED`                      | 最新の受付確認 ID を取得し、候補の入力を再確認する       |

照合後は[成績候補の作成と公表](./RESULTS.md)に進みます。
