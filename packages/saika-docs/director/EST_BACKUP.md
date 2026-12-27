---
description: EST backup の照合対象と JSON・CSV・TSV の入力例、SSMDB2 XML の射数確認、比較結果の読み方を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 独立バックアップの取込形式

[Director 成績・データ保管ガイド](./RESULTS.md#独立バックアップを保存印刷照合する)

「EST backup」には、成績との照合に使う記録と、射数や選手の確認用に保管する原本があります。手動取込と[自動取得](./RESULTS.md#更新される原資料を自動取得する)で同じ形式を使います。

| 手元の資料                                       | 確認先                                            |
| ------------------------------------------------ | ------------------------------------------------- |
| 選手や団体ごとの得点                             | [標準 JSON・CSV](#標準-jsoncsv)                   |
| 独自の列名、タブ区切り、小数にカンマを使う成績表 | [列名を指定する CSV・TSV](#列名を指定する-csvtsv) |
| セッションと射順を含むデータベースの出力         | [SSMDB2 の XML 原本](#ssmdb2-の-xml-原本)         |
| 取込済みの記録と成績の差                         | [明細と照合結果の読み方](#明細と照合結果の読み方) |

## 取込前に確認すること

ファイルは有効な UTF-8 で保存します。上限は 2,097,152 バイト（`2 MiB`）です。成績照合用の JSON・CSV・TSV には次の条件があります。

- 1 ファイルに 1〜1,000 件の成績を入れる。
- `key` は前後の空白を除いて 1〜200 文字の文字列にする。空白を除いた後の値が同じファイル内で重複してはならない。
- 得点は点単位で入力する。10.1 点は `10.1` であり、MQTT の 10 倍表現とは異なる。
- 順位や明細がない場合は省略する。未取得の値を `0` で補わない。

「Result kind」で個人（「Individual」）、団体（「Team」）、混合団体（「Mixed Team」）を選びます。「Team」は予選でのみ選べます。「Comparison key」は次の対応に合わせます。

| Comparison key | `key` に使う値                                          | 対象           |
| -------------- | ------------------------------------------------------- | -------------- |
| Start number   | 「Participants」の「Start #」に登録した公式スタート番号 | 個人           |
| ISSF ID        | 参加者に登録した ISSF ID                                | 個人           |
| Participant ID | Director が参加者に付けた ID                            | 個人           |
| Team ID        | 参加者に登録した団体 ID                                 | 団体・混合団体 |

射座番号、選手名、Lane 制御用の番号は照合キーに使いません。`"001"` と `"1"` は別の値です。表計算ソフトで番号の先頭の `0` が消えていないか確認してください。

### 照合対象の件数

組み込みの[競技種別](../common/COMPETITION_TYPES.md)では、次の範囲を照合します。順位がある成績を上位から件数で選びます。同順位でも件数を超えて追加されることはありません。

| 対象                    | 照合の範囲                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| 個人の予選・Elimination | 順位に代わる区分のない上位 10 件。`ARMIX30` と `APMIX30` は団体のみ                                           |
| 予選の団体・混合団体    | 適格で順位と合計点のある上位 3 組まで。`BR60S` と `BP60` は団体の RTS 照合が不要                              |
| 個人決勝                | 設定は上位 10 件で、最大 8 人。`BR60S_FINAL` と `BP60_FINAL` は照合件数の定義がなく、この経路では比較できない |
| 混合団体決勝            | 上位 3 組。各組の ID を使用                                                                                   |

決勝は対象の成績が確定し、採点や順位に関する問題が解消されてから照合します。順位のない行や区分のある行は対象外です。別途、[RTS の承認条件](./RESULTS.md#rts-照合と承認を記録する)も確認してください。

## 標準 JSON・CSV

「File layout」で「Canonical JSON / CSV」を選び、「Import JSON / CSV」で読み込みます。

| フィールド     | 必須 | 形式                                                |
| -------------- | ---- | --------------------------------------------------- |
| `key`          | 必須 | 文字列。選択した照合キーに一致する値                |
| `totalScore`   | 必須 | 合計得点の数値                                      |
| `rank`         | 任意 | 1 以上の整数。省略または `null`なら順位を比較しない |
| `shotScores`   | 任意 | 射順に並べた得点の数値配列。最大 1,000 要素         |
| `seriesScores` | 任意 | シリーズ順に並べた合計の数値配列。最大 1,000 要素   |

次の例は形式確認用の合成データで、1 人・2 発分です。実際の照合では対象者の記録を揃えます。

```json
[
  {
    "key": "001",
    "rank": 1,
    "totalScore": 20.1,
    "shotScores": [10.1, 10.0],
    "seriesScores": [20.1]
  }
]
```

JSON ファイルは上記の配列、またはその配列を `records` に持つオブジェクトを受け付けます。画面の「Backup records JSON」に手入力する場合は配列を使ってください。得点に `"20.1"` のような文字列は使用できません。

CSV は見出し行を付け、カンマで区切ります。同じ内容は次のように記述します。配列の列は引用符で囲んだ JSON 配列です。順位が不明なら `rank` のセルを空欄にするか、列を省略します。

```csv
key,rank,totalScore,shotScores,seriesScores
001,1,20.1,"[10.1,10.0]","[20.1]"
```

### 標準 CSV で使える列名

CSV の見出しは大文字・小文字を区別しません。空白、`_`、`-` を除いて比較します。例えば `Start_Number` と `Start Number` は同じ列名です。同じ項目に対応する列を 2 つ以上入れると読み込めません。JSON の項目名は上の表のとおりに指定します。

| 項目           | 受理する見出し                                            |
| -------------- | --------------------------------------------------------- |
| 照合キー       | `key`、`participantId`、`startNumber`、`issfId`、`teamId` |
| 合計           | `totalScore`、`score`、`total`                            |
| 順位           | `rank`、`place`、`position`                               |
| 各射・シリーズ | `shotScores`、`seriesScores`。空欄ならその明細は省略扱い  |

見出しを `startNumber` にしても、画面の「Comparison key」は自動で変わりません。照合する番号を選んでください。

## 列名を指定する CSV・TSV

独自の列名や区切り文字を使う `.csv`、`.tsv`、`.txt` は、「Column-mapped delimited text」を選びます。区切り文字はカンマ、セミコロン、タブから選べます。小数点はピリオドかカンマを指定します。列名は見出しと大文字・小文字まで一致させてください。

例えば、小数点にカンマを使う次のファイルを読み込めます。

```csv
Bib;Place;Total;Shot1;Shot2;Series1
001;1;20,1;10,1;10,0;20,1
```

| 画面の設定                           | この例の値                               |
| ------------------------------------ | ---------------------------------------- |
| Key column / Total score column      | `Bib` / `Total`                          |
| Rank column (optional)               | `Place`                                  |
| Column separator / Decimal separator | `Semicolon` / `Comma (630,1)`            |
| Shot score columns in firing order   | `Shot1`、`Shot2` をこの順に 1 行ずつ入力 |
| Series score columns in order        | `Series1`                                |

「Import delimited file」で読み込み、番号、合計、明細の順序を確認します。各行の列数は見出しと揃えます。指定した得点列には数値が必要です。明細がない資料では、その列の指定自体を省略してください。

列名は前後の空白を除いて 100 文字以内にします。得点明細では、各射の列とシリーズの列をそれぞれ 1,000 列まで指定できます。同じ列を複数の項目に指定できません。

## SSMDB2 の XML 原本

手動では「Canonical JSON / CSV」→「Import JSON / CSV」で `.xml` を選びます。保存するのはセッションと射順の資料です。得点の照合に使うレコードは生成されません。

対象は `mysqldump` 直下に名前付きの `database` が 1 つあり、次の `table_data` を各 1 つ含む XML です。DOCTYPE は受け付けません。

| テーブル   | 読み取る情報                                                                                                                |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| `Scheiben` | セッション ID の `ScheibenID`、リスト番号の `StarterlistenID`、選手の `StartNr`、射座の `StandNr`、申告件数の `Trefferzahl` |
| `Treffer`  | `ScheibenID` ごとの姿勢・区分 `Stellung` と、1 から始まる射順 `Treffer`                                                     |

セッションは 1 件以上必要です。未登録のセッションを参照する射や、同じセッション・区分の中で重複する射順は読み込めません。

- `COMPLETE` は、区分 0 を除く各区分で 1 からの連番がそろい、合計件数が `Trefferzahl` と一致する状態。欠番や件数差があれば `INCOMPLETE` になる。
- 自動取得の `CONSISTENT` は、初回と同じデータベース名とセッション構成を確認できた状態。リスト番号、選手、射座、種目 ID（`DisziplinID`）も照合する。変化があれば `UNCONFIRMED` になる。

例えば同じ選手と射座のまま 2 発目が未取得なら、申告件数が 2 発でも `CONSISTENT` と `INCOMPLETE` が同時に成立します。初回の原本と比較し、記録数を別に確認してください。

## 明細と照合結果の読み方

「Required comparison detail」で比較する範囲を選びます。

| 選択肢                        | 比較条件                                                 |
| ----------------------------- | -------------------------------------------------------- |
| Compare all supplied details  | 資料に含まれる明細を比較する。省略した明細は必須にしない |
| Require every series          | シリーズ明細を必須にする                                 |
| Require every shot            | 射の明細を必須にする                                     |
| Require every series and shot | 両方の明細を必須にする                                   |

比較には裁定・修正を反映した成績が使われます。減点がシリーズや総得点だけに適用される場合があるため、各射の単純合計と一致するとは限りません。

予選の団体・混合団体では、明細として照合できるのはシリーズ合計だけです。各選手の射を連結して入力しないでください。混合団体決勝では、射別・シリーズ別の明細を照合できません。`shotScores` と `seriesScores` を省き、「Compare all supplied details」を選んでください。

「Compare and retain」の後は「Comparison details」を開きます。合計点と各明細はそれぞれ差の絶対値が `0.000001` 点未満なら一致です。明細は配列の長さと順序も一致する必要があります。順位は指定した場合だけ照合します。

| 表示            | 意味と確認点                                                           |
| --------------- | ---------------------------------------------------------------------- |
| `MATCH`         | 比較した値が一致した                                                   |
| `MISMATCH`      | 合計、順位、明細のいずれかを確認する。必須の明細の欠落や比較不能も含む |
| `MISSING`       | 対象の行や必須の明細が原資料にない。空の配列も明細の欠落として扱われる |
| `UNAVAILABLE`   | 比較すべき明細が Director 側にない                                     |
| `NOT_REQUESTED` | 必須でない明細を原資料で省略した。空配列 `[]` は省略と異なる           |
| `EXTRA`         | 原資料だけにある行。保存されるが、確認済みの成績には含まれない         |

`VERIFIED` には対象が 1 件以上あり、そのすべてが一致していることが必要です。対象に手動修正があれば確認文も必要です。`EXTRA` だけでは不一致になりません。`REVIEW REQUIRED` の場合は照合キー、明細、修正の確認文を見直します。

取込後に「Backup records JSON」を編集すると、保存原資料との関連付けが外れます。原資料に基づいて照合し直す場合は「Retained source files」の「Use source records」で読み直してください。成績を修正した場合も、現在の成績で再照合します。

## 取込できないとき

| エラー・症状                     | 対応                                                          |
| -------------------------------- | ------------------------------------------------------------- |
| 形式・文字コード・サイズのエラー | 拡張子と「File layout」を合わせ、UTF-8 で上限以内かを確認する |
| 列がない、または複数見つかる     | 見出し名、列の重複、区切り文字を確認する                      |
| 得点や順位が不正                 | 単位記号や桁区切りを除き、小数点設定と数値を確認する          |
| キーの重複・未登録               | 対象種目の参加者登録と照合キーを確認する                      |
| 読込中にファイルが変化した       | 書出し完了後のファイルを選んで再実行する                      |

この形式は成績照合用です。Director 全体を戻す場合は [データベースの復元](./RESULTS.md#バックアップから復元する) を使用します。

## 実装の参照先

- [標準 JSON・CSV](../../saika-director/src/main/modules/est-backup-verification/domain/EstBackupRecordParser.ts)、[列名を指定する形式](../../saika-director/src/main/modules/est-backup-verification/domain/ColumnMappedEstBackupRecordParser.ts)
- [XML 原本の記録数と構成の確認](../../saika-director/src/main/modules/est-backup-sources/domain/ArchivedSeriesJournal.ts)
- [照合対象の選択](../../saika-director/src/main/modules/est-backup-verification/application/EstBackupVerificationService.ts)、[決勝の条件](../../saika-director/src/main/modules/est-backup-verification/infra/FinalEstBackupSubjectSource.ts)、[点と明細の比較](../../saika-director/src/main/modules/est-backup-verification/domain/EstBackupComparator.ts)
