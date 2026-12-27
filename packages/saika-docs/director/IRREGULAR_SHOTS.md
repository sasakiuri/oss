---
description: 隣射や過剰弾の調査、25m 決勝の違反、Irregular shot cases での観測資料の登録、裁定と公表保留を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 誤射・過剰弾と決勝の違反を審査する

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

大会の種目に関連付けた競技で、ほかの標的への誤射、過剰弾、帰属に疑問のある着弾などを調査します。案件を開くと公式公表や決勝の最終宣言は保留になります。調査や観測資料の登録で得点は変わりません。

## 対象の射座と時間を指定する

1. 「Competition Control」→「Shot incidents & malfunctions」→「Irregular shot cases」を開く。
2. 「Case type」で誤射は「Crossfire」、過剰弾は「Excess shots」、疑義のある射は「Disputed shot」を選ぶ。25m 決勝では下表の項目も選べる。
3. 「Subject Lane」で対象の射座を選ぶ。「Adjacent Lanes to compare」で比較する射座を最大 6 つ選ぶ。対象の射座は含めない。
4. 「Occurred at」に発生時刻を入力する。「Evidence window start」と「Evidence window end」で検索範囲を秒単位で指定する。最長 30 分。
5. 「Reporting official」「ISSF rule reference」「Initial observation」に担当者、根拠条項、最初の観測内容を入力する。「Open case and hold official publication」を押す。

初期値は入力欄を用意した時刻とその前後 15 秒です。発生時刻を変えても検索範囲は動きません。たとえば 10 時の発生を前後 15 秒ずつ調べるなら、9 時 59 分 45 秒から 10 時 0 分 15 秒までを指定します。

### 25m 決勝で追加される項目

「RulePack guidance」で根拠条項と処置を確認します。[25m 決勝の得点](../common/COMPETITION_TYPES.md)はヒット数です。

| Case type                    | 対象                      | Rule Pack が示す処置                                                                                                   |
| ---------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Late or unfired shot         | `RFPM_FINAL`              | 時間超過や未発射の射をミスとし、1 件ごとにそのシリーズからさらに 1 ヒット減じる。時間超過は OT と記録                  |
| Two shots on the same target | `RFPM_FINAL`              | 同じ標的の 2 発目をミスとし、そのシリーズからさらに 1 ヒット減じる                                                     |
| READY position violation     | `RFPM_FINAL`、`P25_FINAL` | 腕を上げるのが早い、または下げ方が不十分との合図がジュリー 2 人以上からあった場合。初回は 2 ヒット減、再度の違反は失格 |

## 観測を案件に関連付ける

検索には射撃時刻を使い、範囲の両端を含めます。「Fired」「Lane」「Series / shot」「Score」を照合します。「No shot observations in this window.」の場合は、対象の競技・射座・検索範囲と [Lane からの着弾の再送](../lane/MQTT_DESIGN.md) を確認してください。

「Official name」に担当者を入力します。「Evidence relation」で関係を選び、該当行の「Link」を押します。状態が `OPEN` または `REFERRED` の間に追加してください。

| Evidence relation | 関係                   |
| ----------------- | ---------------------- |
| `SUBJECT`         | 調査対象の射           |
| `POSSIBLE_SOURCE` | 誤射元の候補           |
| `RECIPIENT`       | 誤射を受けた側         |
| `CONTEXT`         | 前後の射などの参考資料 |

「Irregular shot cases」の時系列には、同じ観測の再送も表示されます。識別子と元の内容が一致する観測は、Lane が後から再送したものも含めて、同じ案件の同じ関係には 1 回だけ登録できます。

## 裁定を記録して保留を解除する

1. 「Case action」で経過の追記には `NOTE`、ジュリーへの付託には `REFERRED` を選ぶ。「Official name」「Statement」を入力し、「Append case action」で記録する。
2. 裁定を受けたら、同じ種目の [事故報告](./RESULTS.md#事故報告を記録する) を用意する。採点に関わる場合は、対象の [採点の裁定](./RESULTS.md#資料に基づいて得点を修正する) や [失格判定](./RESULTS.md#失格判定と撤回を記録する) も先に行う。
3. `RESOLVED` を選び、「Jury resolution」と「Range Incident Report」を指定する。`NO_SCORE_CHANGE` 以外では「Active scoring decisions」から有効な採点判断を 1〜20 件選ぶ。
4. 担当者と判断を入力し、「Append case action」を押す。公表の保留理由を確認する。解決後に終了を記録する場合は `CLOSED` を選ぶ。

新しい報告や裁定が候補にないときは「Refresh」で読み直してください。「Active scoring decisions」には、同じ種目・ラウンドで他の競技に限定されていない有効な判断が並びます。

事故報告の無効化や採点判断の撤回があると、終了済みでも再び保留になります。`RESOLVED` または `CLOSED` から `REOPENED` で再開し、有効な記録で裁定し直します。誤登録は `VOID` で無効にすると以後は追記できません。終了済みなら先に再開します。
