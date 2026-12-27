---
description: 発行した順位表を再現し、進出者の名簿と開始時得点、辞退と繰り上げ、団体成績や資格判断への影響を照合します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 個人予選の保管・選考と訂正後の再確認

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

事務用 Node で公表した個人予選を調べます。`ARCHIVE` には[バックアップ](./BACKUP.md)の保存先を指定します。`LEDGER_SHA256` と `HTML_SHA256` は別に控えた値で、`sha256:` を付けません。

## 公表時の順位表を再現する

個人予選の速報や最終順位表を長期保管する場合は、バックアップのほかに、照合に使った事務用配布物と対応する Node.js を保管します。配布物には記録を読むための定義ファイルと帳票を作るプログラムが含まれます。配布物と Node.js の SHA-256、公表 ID、公表時に書き出した HTML ファイルの SHA-256 を別の保管先に控えてください。

初回と定期点検に加え、保管媒体を替えた際にも、配布物と Node.js を控えの SHA-256 で確認してから、オフラインの端末で次のコマンドを実行します。

```sh
node packages/saika-node/src/archive.mjs verify ARCHIVE --sha256 LEDGER_SHA256 --publication PUBLICATION_ID --document-sha256 HTML_SHA256
```

このコマンドは台帳を読み取り専用で開き、公表時の規則と会場提出版から帳票を再生成します。保管した帳票と再生成した帳票が公表時の SHA-256 に一致したら、確認日と出力を保管してください。`verifiedPublication.rules` に規則文書の版と参照箇所が載ります。署名付きの会場提出版では、台帳内の公開鍵で署名を照合します。`sources` の `signingKeySha256` が `null` の提出版には署名がありません。

### 同点の規則を変えて試算する

公表済みの個人予選で、同点を扱う規則を変えた場合の順位を調べるには、試算用の `QualificationRankingPolicy` を JSON ファイルに保存します。`scopeId` には公表版と同じ対象を、`ruleRef` には試算に使う規則の版と条項を指定してください。同点をすべて同順位とする場合は、`tieBreaks` を空の配列、`seriesCount` を `null`、`completeTie` を `SHARED_RANK` にします。

公表当時の配布物で帳票を照合した後、試算に使う配布物で次のコマンドを実行します。

```sh
node packages/saika-node/src/archive.mjs compare-rules ARCHIVE --publication PUBLICATION_ID --policy trial.json --sha256 LEDGER_SHA256 --document-sha256 HTML_SHA256
```

`changes` には順位が変わる選手のエントリー ID、成績版、公表順位と試算順位が並びます。試算には指定した公表版の成績を使います。同点の解消に役員の判断や追加資料が要る場合は `UNRESOLVED` と理由が表示されます。試算結果は台帳とは別に保管してください。

`UNRESOLVED` の終了コードは `2` です。元の公表版や台帳上の順位は変わりません。

## 進出者の名簿案を作る

正式成績の `PUBLICATION_ID` と進出先の `ROUND_ID` を指定します。採用規則の `archivedSelection` で、`FIXED_PLACES_BY_ISSUED_RANK`、定員 `places`、条項 `ruleRef` を確認します。

```sh
node packages/saika-node/src/archive.mjs draft-selection ARCHIVE PUBLICATION_ID ROUND_ID --sha256 LEDGER_SHA256
```

`DRAFT` なら `list` に名簿案と開始時得点、`sourceRevisions` に名簿順の成績版が載ります。担当役員が内容を確認し、大会の手続に従って承認してください。定員の境界が同順位の場合や、指定した成績版が訂正・審査の対象になった場合は作成を保留します。

辞退・繰り上げの裁定があるラウンドでは、通知と適用が完了すると `FILED_SELECTION` が表示されます。`list` は裁定で認められた名簿です。`withdrawalRuling` で裁定 ID と名簿原本のダイジェストを確認できます。通知や適用が未完了の場合は名簿の作成を保留します。`check-selection --check-current` は提出した名簿を裁定後の名簿と照合します。

## 提出した選考名簿と照合する

提出済みの選考名簿を照合するには、正式成績の `publicationId`、`scopeId`、`documentDigest` を JSON に保存します。名簿に記載された出場 ID を配列 `entryIds` に入れてください。

```sh
node packages/saika-node/src/archive.mjs check-selection ARCHIVE FILED_LIST.json --sha256 LEDGER_SHA256
node packages/saika-node/src/archive.mjs check-selection ARCHIVE FILED_LIST.json --sha256 LEDGER_SHA256 --check-current
```

最初の例は公表時の順位と照合します。2 つ目の `--check-current` は、バックアップを作成した時点での審査・訂正や辞退の裁定も調べます。

| `state`                        | 確認結果                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `CONSISTENT_WITH_ISSUED_RANKS` | 公表時の順位による選考と一致                                                                            |
| `CONSISTENT_WITH_FILED_RULING` | 辞退の裁定を反映した名簿と一致                                                                          |
| `FILED_LIST_DIFFERS`           | 公表時の選考と不一致。選手と成績版を確認する                                                            |
| `OFFICIAL_REVIEW_REQUIRED`     | `reason` を確認し、資料を役員に渡す。定員の定めがない、最終枠が同順位、順位のある選手が足りない場合など |

一致は終了コード `0`、不一致と要確認は `2` です。処理に失敗したときは `1` です。

提出済み名簿に記載された選手の成績版は、照合結果の `filedResultRevisions` で確認できます。名簿の `selectionRoundId` と開始時得点の書類に記載されたラウンドが異なると、両方の ID と `FILED_DESTINATION_ROUNDS_DIFFER` が表示されます。元の書類を照合してください。

### 開始時得点と実施回

次ラウンドの開始時得点も照合する場合は、提出済み名簿にラウンド ID と各選手の開始時得点を含めます。対象ラウンドの採用条項に従い、ゼロから始めるか、予選の正式得点を引き継ぐかを照合します。結果には参照した成績の版と照合先の得点が載ります。条項が登録されていないラウンドは担当役員が確認してください。

`nextRound.roundId` と `nextRound.openingScores` を使います。選手ごとに `entryId`、0.1 点単位の `initialScoreX10` を指定します。規則は `START_AT_ZERO` または `CARRY_ISSUED_TOTAL` です。点数が異なる場合は `FILED_OPENING_SCORES_DIFFER` と表示されます。

進出先の実施回が決まっている場合は、提出する名簿の `nextRound.runId` にその ID を記入します。辞退による繰り上げを裁定するときは、元の名簿、繰り上げ後の名簿、別の担当者が提出したラウンド状況報告の 3 通で実施回の ID を照合します。`--check-current` での `FILED_DESTINATION_RUN_UNCONFIRMED` は、名簿が公表順位と一致し、実施回を裏付ける裁定が台帳に見つからなかった場合の表示です。

## 辞退と繰り上げの裁定を確認する

進出者が辞退した場合は、対象ラウンドの資格判断として辞退届を受理します。辞退届、開始前だったことを示す別担当者の記録、元の選考名簿、変更案を添付してください。担当役員は採用規程と受付時刻を照合し、空席とするか、提出済みの繰り上げ案を認めるかを裁定します。

署名付きの `FiledSelectionWithdrawal`、`FiledSelectionRoundStatus`、変更前後の `FiledSelectionList` の 4 通を使います。同じラウンドと公表版を指しているか確認します。締切の判定には中央の受付時刻を使います。

`selectionWithdrawalRule` が `NO_SUBSTITUTION` の場合は空席とします。`NEXT_ISSUED_RANK` で期限内の申告なら、資格を満たす次順位の候補を確認します。候補が同順位の場合や開始状況が不明の場合、元の順位が審査中の場合は担当役員に戻します。

```sh
node packages/saika-node/src/archive.mjs selection-withdrawal ARCHIVE DECISION_ID --sha256 LEDGER_SHA256
```

裁定の権限、期限、変更前後の名簿、送達状況を確認します。`CONFIRMED` は確認済みで終了コードは `0`、次の場合は `2` です。

- `AWAITING_CONFIRMATION` は送達または適用の確認待ち。
- `SUPERSEDED` は同じ公表版とラウンドで、後続の裁定がある。次の辞退では直前に承認した名簿と照合する。
- `REVIEW_REQUIRED` は裁定の失効、効力停止、先行する判断や元の成績の再審査などを確認する。

### 進出を確定する

繰り上げ後の名簿を確定するには、選考の任命を受けた担当者が、正式成績の候補 ID、裁定 ID、名簿原本のダイジェストを指定して `ConfirmAdvancement` を送ります。`advancements` の確定記録から、選手別の成績版、選考規則、担当者の任命、進出先の実施回を確認できます。元の成績が審査に戻ると、確定記録の表示は `REVIEW_REQUIRED` に変わります。

## 訂正後の正式成績と照合する

選考の根拠にした成績が訂正された場合は、訂正後のバックアップを指定し、`check-selection`に `--check-current` を追加してください。訂正の審理中は、確認を保留した理由と元の成績による照合結果が表示されます。新しい最終成績が公表された後は、提出済みの同じ名簿を新旧の成績で照合できます。根拠にした版が替わった場合は、該当者が同じでも、名簿と両方の照合結果を役員の再確認に回してください。

訂正後の正式成績であらためて選考した場合は、同じ実施回の新しい裁定 ID、候補 ID、名簿原本のダイジェストを指定します。選考 ID は以前と同じものを使い、`expectedAdvancementRevision` に現在の版を指定してください。新旧両方の案件を担当する役員が再確定すると、選考の版が1つ進みます。確定記録の照会に `GET /api/v3/resources/advancements/{id}?revision=1` を使うと、初版の名簿とその根拠を確認できます。

### 団体成績と複数の名簿への影響

罰点の訂正が団体順位や提出済みの選考名簿にも及ぶ場合は、訂正前後の団体成績表を用意します。両方の表に、参照した正式な個人成績の `scopeId`、`publicationId`、`documentDigest` を記入してください。各団体の `teamId`、順位 `rank`、0.1 点単位の合計 `totalX10` と、集計対象の各選手の `entryId`、`resultRevisionId` を記録します。

```bash
node packages/saika-node/src/archive.mjs compare-ranking-papers ARCHIVE FILED_LIST ORIGINAL_TEAMS REVISED_TEAMS --sha256 LEDGER_SHA256
```

`FiledTeamStandings` の `teams` に団体、`members` に集計対象の選手を記載します。不明な順位や合計は `null` とします。別の公表版や対応しない成績版を参照する表は照合できません。

訂正後の最終成績が公表されると、個人の順位・得点・成績版の変更と、再確認が必要な団体を照合できます。団体の順位と得点は提出された各表の記載値です。合計点が変わらず順位だけが動いた団体も確認してください。順位、得点、構成員の記載が不足した団体は `incompleteTeams` に表示されます。照合結果と新旧の団体成績表、選考名簿を審査案件に添付してください。

選考名簿が複数ある場合は、同じコマンドに `--selection-register FILE` を加えます。一覧ファイルの `selections` に各名簿の `paper` を記入してください。開始状況を記録した書類があれば、`commencement` も添えます。どちらも事務用 Node へ提出した原本の `uploadId` と `documentDigest` で指定します。

名簿の原本には、元の個人成績の `scopeId`、`publicationId`、`documentDigest` を記載します。元の団体表の `teamPaperDigest` と名簿の `selectionId` も必要です。選考の根拠となった選手、団体、他の名簿の ID を、それぞれ `entryIds`、`teamIds`、`parentSelectionIds` に記入してください。

開始状況の原本には同じ `scopeId` と `selectionId`、名簿の `selectionDocumentDigest`、観察時刻 `observedAt` を記入します。`status` は、開始を確認した場合に `REPORTED_STARTED`、未開始を確認した場合に `REPORTED_NOT_STARTED` とします。

照合結果の `affectedSelections` で、再確認が必要な名簿と、その根拠となる選手・団体・名簿を確認できます。開始状況の資料がなければ `UNKNOWN` と表示されます。担当者は該当する名簿ごとに影響を案件として登録してください。

## 失格や参加区分の訂正と帳票の審査

失格の正式判断を受けて、個人成績表、団体成績表、選考名簿を再確認する場合は、帳票ごとに審査案件を登録します。各案件の `eligibilityReview` に判断の ID・版・ダイジェスト、出場 ID、帳票の種類、原本のダイジェストを記入し、該当する帳票を添付してください。受付後、事務用 Node の配布先で次のコマンドを実行します。

```bash
node packages/saika-node/src/archive.mjs eligibility-reviews ARCHIVE DECISION_ID ENTRY_ID --sha256 LEDGER_SHA256
```

帳票の `recordKind` は `INDIVIDUAL_STANDINGS`、`TEAM_STANDINGS`、`SELECTION_LIST` です。各原本を `DOCUMENT` として添付します。

結果には、判断に使った規則、担当役員の任命、帳票ごとの受付番号と審査状況が表示されます。終了コードが 2 の場合は、未受付の帳票、判断や原本と一致しない案件、判断自体の再審査や効力停止を確認してください。3 件の受付が済んだ後も、各帳票を訂正するかどうかは担当役員が判断します。

`REVIEW_CASES_FILED` は失格に関する 3 種類の帳票の審査が受付済みの状態です。[参加区分の訂正](../director/RESULTS.md#参加区分の確認と訂正)では、3 種類すべての裁定を送達し、適用を確認した時点で `PAPER_REVIEWS_CONFIRMED` と表示されます。
