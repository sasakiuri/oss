---
description: 会場から本部へ成績を提出し、未着と欠場を区別します。ODF 2024 XML、紙からの転記、訂正、独立した台帳間の裁定の受け渡しを説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 会場成績の提出と訂正

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

本部で[成績の候補を作る](./RESULTS.md)には、登録済みの会場が `SubmitVenueResult` で成績を提出します。申告への添付や[受付台帳の同期](./VENUES.md)と区別してください。

各会場が独立して提出した成績を本部で集約できます。複数会場の決勝を一発ごとに同期する機能は、この版では利用できません。依頼を受けた担当者は、申出と添付資料を案件に保存し、対応できない理由と大会が指定した照会先を記録してください。

## 記録媒体で届いたファイルを資料として保管する

他会場から記録媒体で届いた成績ファイルは、中央の受付担当者が案件の参考資料として保管します。提出者、会場、申告された版、受領日時、出所と署名の確認状況を申述に記入し、受け取ったファイルを[そのまま添付](./EVIDENCE.md#原本を添付する)してください。版の異なるファイルは同じ案件に別々に添付します。再提出された写しは元の追記 ID で照合できます。添付した成績は中央の公式集計には入りません。

## 本部で会場と提出担当者を登録する

`venueResultRegisters` に `scopeId`、`scope`、`ruleDependencies` と `venues` を登録します。`ruleDependencies` には採用する `RULE` と計算プログラムの `ENGINE` を指定します。`venues` には会場ごとに `venueId`、`sourceEpoch`、予定した `entryIds` を指定します。同じ範囲の 1 つの出場 ID は 1 会場に割り当てます。

[担当者の登録](./ENROLLMENT.md)では、`scopeId` に対応する `scopeDigest` を[受付範囲の確認](./COVERAGE.md)の `inputs` で取得できます。

| 設定例          | 権限と担当                                                                                                     |
| --------------- | -------------------------------------------------------------------------------------------------------------- |
| `venue.json`    | `venue-result-submitter`。会場と世代、本人、任命 ID と世代を登録し、`SubmitVenueResult` を扱えることを確認する |
| `evidence.json` | 同じアカウントの `evidence-submitter`。会場成績表や原本を添付する                                              |
| `meet.json`     | 本部の `candidate-preparer`。対象範囲の全会場を照会する                                                        |

同じ選手が複数種目に出場する場合は、日程表の各枠に選手 ID、種目 ID、出場 ID（`entryId`）、試行 ID（`attemptId`）と開始・終了の UTC 時刻を記録します。本部は日程表の届出に使った案件 ID と原本のダイジェストを、成績台帳の `attemptTimetable` に登録します。会場担当者は成績を提出するときに、出場 ID と対応する試行 ID を指定してください。`compare-entry` で提出時の日程と成績版を確認できます。

## 会場から提出する

### 予定と版を照会する

```sh
node packages/saika-node/src/venue-results-desk.mjs status --enrollment venue.json --scope-id RESULT_SCOPE_UUID
```

自会場の出場 ID と直前の提出 ID を確認します。返された `registerDigest` を会場成績表に、`meetRevision` を提出コマンドの `expectedMeetRevision` に使います。

### 会場成績表と原本を添付する

`VenueResultSheet` を UTF-8 の JSON（`application/vnd.saika.venue-results+json`）にします。`256 KiB` を超えるときは、同じ版のヘッダーを使い、明細を複数のファイルに分けてください。

- ヘッダーに `workspaceId`、`meetId`、`scopeId`、`venueId`、`sourceEpoch`、`submissionId`、`registerDigest` を記載する。
- 初版の `sourceRevision` は文字列 `"1"`、`previousSubmissionId` は `null`。訂正では直前の提出 ID を指定し、版を 1 つ進める。世代更新後は直前の提出 ID を引き継ぎ、版を `"1"` から始める。
- `entries` に出場 ID、変更しない成績版 ID（`resultRevisionId`）、申告値 `reportedResult` を記載する。未着の行は省き、欠場の申告は `DNS` として残す。

`submission.json` は確認済みの `SubmitVenueResult` です。対象は提出 ID です。`manifest` に大会と会場、予定した全出場 ID、届いた成績版、規則などの参照、未解決の案件 ID を記載します。

`artifactRefs` に各ファイルの SHA-256、サイズ、メディア型と生成プログラムのダイジェストを指定します。`scope.json` は登録した `scope` です。原本ごとに `attach` を実行してから `submit` を送ります。

```sh
node packages/saika-node/src/venue-results-desk.mjs attach --enrollment evidence.json --scope scope.json --command submission.json --file results.json
node packages/saika-node/src/venue-results-desk.mjs submit --enrollment venue.json --command submission.json
```

会場の版と大会全体の版、確認した役員、提出内容のダイジェストと参照資料を受付控えで照合します。`MEET_REVISION_CHANGED` の場合は `status` を再度実行し、大会の最新の版と新しいコマンド ID で提出します。会場成績表と直前の提出 ID は維持します。

## ODF 2024 の個人成績を読み取る

会場の `externalResultSource` に発行元と出場 ID の対応を登録します。発行元や対応を変える場合は新しい `sourceEpoch` を使います。下は試験用（`feedFlag` が `T`）の `source.json` と `result.xml` の例です。本番は `P` を指定します。

```json
{
  "format": "ODF_2024_OFFICIAL_POINTS",
  "competitionCode": "MEET",
  "documentCode": "RESULT",
  "source": "DESK",
  "feedFlag": "T",
  "competitors": [{ "code": "A01", "entryId": "68def2cb-a132-4804-9918-d64548157e15" }]
}
```

```xml
<OdfBody CompetitionCode="MEET" DocumentCode="RESULT" DocumentType="DT_RESULT"
  Source="DESK" ResultStatus="OFFICIAL" FeedFlag="T" Version="1">
  <Competition>
    <Result ResultType="POINTS" Result="617.4">
      <Competitor Type="A" Code="A01" />
    </Result>
  </Competition>
</OdfBody>
```

UTF-8 の `application/xml` で 1 ファイル `256 KiB` までです。登録した全員の個人合計点を 1 人 1 行で指定します。得点は整数または小数第 1 位までです。団体成績や `IRM` 付きの行は扱えません。

```bash
node packages/saika-node/src/official-result-export.mjs --profile source.json --file result.xml --watch
```

`--watch` は約 1 秒ごとに読み直し、状態に変化があれば出力します。古い版や同じ版で異なる原本が届くと `EXTERNAL_RESULT_VERSION_STALE` になります。直近の完全な版は `lastComplete` で確認できます。`--watch` を省くと 1 回だけ確認し、`READY` なら終了コード `0`、`WAITING` なら `2` です。

`WAITING` の行で待機理由を確認してください。登録した全員の合計点がそろうと、`READY` に版番号と原本のダイジェストが表示されます。会場担当者が XML 原本と提出票を添付して提出すると、本部の台帳に反映されます。交換中の空ファイルや書きかけの版を提出しても、台帳には前回受理した成績が残ります。

## 本部が受領状況と候補の入力を調べる

```sh
node packages/saika-node/src/venue-results-desk.mjs status --enrollment meet.json --scope-id RESULT_SCOPE_UUID
node packages/saika-node/src/venue-results-desk.mjs candidate-sources --enrollment meet.json --command create-candidate.json
```

`status` の `rows` に会場ごとの提出 ID、成績の版と申告値が表示されます。読み取り中に登録や成績が更新されたら再度照会します。

| `state`               | 確認結果                                   |
| --------------------- | ------------------------------------------ |
| `AWAITING_SUBMISSION` | 会場が未提出                               |
| `MISSING_ENTRY`       | 提出済みの版に該当者の成績がない           |
| `NO_ENTRIES_EXPECTED` | 予定した出場 ID がない会場                 |
| `RECEIVED`            | 受領済み。申告された欠場の値も含む         |
| `REGISTER_CHANGED`    | 登録が変わった。会場に新しい提出を依頼する |

`ruleStatus` が `REVIEW_REQUIRED` の場合は、本部と会場で規則や計算プログラムの版を照合してください。

本部で候補を作成する担当者は、`candidate-sources` に`CreateResultCandidate`を渡します。大会が採用した公表手続と指定の受付確認が有効なら、`inputSubmissionIds` に照合を通った会場の提出 ID が入ります。規則版や計算根拠が異なる会場、結果の欠落や未決案件がある会場は、`sources` の理由と提出 ID を確認し、必要に応じて会場に原資料を照会してください。用途に合う手続を特定できない場合や受付確認が古い場合、入力一覧は空になります。照合結果の `cutDigest` を控えてください。

未決の抗議を注記できる速報の場合のみ、条件を満たせば未決でも候補の入力に使えます。`ARCHIVED_RESULT_INPUT_PENDING` の場合は、[取り込んだ原資料と会場の提出版を照合](./IMPORTS.md)します。

## 個人予選の転記と訂正

競技後に役員が確認した個人予選の成績から最終結果の候補を作るには、`FINAL_RESULTS` を指定します。各会場の担当者は確認に使った原資料を提出票に添付します。各エントリーの `qualification` に原資料のダイジェスト、成績区分、確定した数値を記入してください。合計点とシリーズ得点は 0.1 点単位の整数で記録します。

紙の集計表から転記するときは、紙面の写しを添付し、候補の「原資料の SHA-256」と写しのダイジェストを照合します。エントリー ID を手掛かりに、合計とシリーズ得点を紙面と見比べてください。転記を訂正する場合は、同じ原票を参照した新しい成績版を作り、直前の提出 ID を指定して提出します。訂正後の会場提出 ID とエントリー ID を指定して、次のコマンドで直前の提出と比較できます。

```sh
node packages/saika-node/src/venue-results-desk.mjs compare-entry --enrollment venue.json --submission SUBMISSION_UUID --entry ENTRY_UUID
```

`differences` に変わった項目と訂正前後の値が表示されます。`before` と `after` の受付控えで提出担当者と任命 ID を確認してください。別の訂正文書を根拠にした場合は、各成績版の `sourceDigest` を対応する原資料と照合します。

## 裁定を反映した会場成績を提出する

同じ裁定で複数の選手の事後成績を訂正するときは、裁定案に各選手の出場 ID、担当会場の Node ID と世代、訂正前の会場成績の版を記録します。各会場の担当者は、指示された欠場（DNS）、棄権（DNF）、失格（DSQ）の区分と根拠資料を訂正版に添え、該当する出場 ID の行に「APPLIED」を記録して提出してください。会場が裁定を保存した時点では「STORED」を記録できます。一部の選手だけ訂正が済むと「Decision effects」に「partially applied」と表示されます。役員が全員分の適用記録を確認し、送達と案件の終結を済ませるまで、正式成績の発行は保留されます。

### 会場と本部が独立した台帳を使う場合

両方で同じ成績台帳の登録内容と採用規則を使います。SQLite、Node ID、世代、Ed25519 の署名鍵は別々にしてください。`venueRecordExchange.signingKeyFile` に自分の秘密鍵を設定します。

本部は `owners` に会場ごとの `nodeId`、`epoch` と `publicKeyFile` を指定します。会場は `issuer` に本部の同じ 3 項目を指定します。鍵を照合して登録し、鍵の変更時は世代を更新します。

1. 会場側に原本を添付して初版を提出する。本部にも同じ原本を添付し、`forward` で会場の `ownerAttestation` を含む初版を送る。
2. 裁定の発行後、`entry-order` で出場 ID ごとの署名付き指示を取得する。成績表の該当行に `issuedOrder` と `decisionApplication` を記載する。
3. 会場側に原本と訂正版を提出する。本部にも原本を添付し、`forward` で受理済みの訂正版を送る。

```sh
node packages/saika-node/src/venue-results-desk.mjs entry-order --enrollment venue-at-office.json --decision DECISION_UUID --entry ENTRY_UUID
node packages/saika-node/src/venue-results-desk.mjs forward --enrollment venue-at-office.json --owner-enrollment venue-local.json --command office-submission.json
```

本部へ送るときは `manifest` と提出 ID を維持し、本部の `expectedMeetRevision` と本部への提出用コマンド ID を使います。通信が途切れたら、同じ原本とコマンドで再試行します。未提出分を Director の「Decision effects」で確認してください。

会場で訂正版を保存した後に古い署名付き裁定が届くと、再提出時に `ENTRY_ORDER_SUPERSEDED` と表示されます。元の裁定は中央の記録で閲覧できます。現行の裁定 ID と対象の出場 ID を確認し、会場の台帳で適用済みの版を照合してください。

詳しい形式は[会場成績の提出](../../saika-node/README.md#receive-results-from-registered-venues)と[独立した台帳での署名](../../saika-node/README.md#exchange-archived-rulings-between-independent-venue-ledgers)を参照してください。
