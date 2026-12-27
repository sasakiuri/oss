---
description: Director の Ballot desk で案件の受理・付託、審理資料の確認、投票・締切、個人裁定を行う手順です。委員の交代や接続が切れたときの対処も示します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 申告の審理と投票

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

[申告の受付](./RECEIPTS.md)で発行した受付番号をもとに案件を開きます。大会が採用した規則で、担当する機関、審理の方法、権限と期限を確認してください。

## Ballot desk に接続する

1. 事務局は [役員の任命と規則の採用](../node/AUTHORITY.md) を済ませる。担当者に `procedure-official` の権限を付与し、本人の `personId` と案件の `caseIds` を登録する。
2. [端末の接続設定](./RECEIPTS.md#受付端末と審理端末を準備する) に従って `ballot-desk.json` を置く。設定した担当者がサインインする。
3. 「Championships」→「Ballot desk」→「Connect to ballot desk」を押す。接続先と「Workspace」「Meet」「Voter」「Account」を照合する。

| 作業                                     | 開く場所                                            |
| ---------------------------------------- | --------------------------------------------------- |
| 付託先を選ぶ、申告を関連付ける、終結する | 「Manage assigned cases」→「Assigned cases」        |
| 委員として投票する、投票を締め切る       | 「Assigned hearings」で案件と裁定案を選ぶ           |
| 任命された本人が個人裁定を発行する       | 「Review individual decisions」→「Review proposal」 |

一覧が空の場合は、本人の ID、案件の割当、職務、任命の期間と対象範囲を確認します。閲覧専用の接続では、投票や締切などの変更はできません。

## 案件を開いて審理に回す

「Manage assigned cases」で受付番号、種類、当事者、範囲、申告内容を確認します。同じ事象を扱う申告が複数あれば「Link cases」で関連付けます。各申告の受付番号、当事者、受付時刻は個別に残ります。

1. 「Route case for hearing」を押す。「Adopted case procedure」で担当できる役職、規則の ID と版を照合する。
2. 受理する場合は「Admit for hearing」、保留する場合は「Leave undecided」を選び、理由を入力する。
3. 「Review operation」で接続先の URL、窓口のプロファイル ID、大会 ID、受付番号、対象と判断を確認する。誤りがあれば「Cancel」で入力に戻る。内容が正しければ「Confirm operation」で確定する。
4. 保留後に受理するときは、案件を開き直して「Review admissibility」で「Admit for hearing」を選ぶ。

案件、接続先や規則が変わったら、担当窓口に再接続して最新の手続で確認し直します。上訴の受理は[上訴案件の手続](./OPERATIONS.md#案件を関連付けて外部機関に引き継ぐ)に従います。

### 規則の適用に疑問がある場合

該当する規則が不明な申告は、「Case route」で「Matter not covered by the rules」を選び、申立人の説明を原文のまま入力します。審理担当者は、対象となる記録と似た事例を照合してください。参照した規則を発行年や改訂番号で特定し、検討した条項を示します。協議が必要な場合は、任命された役員の回答と根拠資料を裁定案に結び付けます。既存の条項が適用できるときは、その条項と判断理由を記録します。

## 審理資料と裁定案を確定する

事務局では、権限のある役員が Node に次の順で記録します。[当事者の聴聞](./RECEIPTS.md#当事者の追記と翻訳)が必要な場合は、審理の対象となる記録をそろえてください。

1. `FreezeCaseRecord` で対象の資料と案件の版を固定する。合議の場合は、`ConstitutePanel` で任命、出席、利害関係と議長を確認した委員構成を登録する。
2. `DraftDecision` で資料と手続に基づく裁定案を作る。必要に応じて協議し、対象の提案に対応する回答を記録する。
3. 合議では `OpenDeliberation` で審議を開く。重要な資料が追加されたら、資料と提案の版をあらためて確認する。

裁定案には認定した事実と判断理由を記入し、大会が採用した規則の版と条項を示してください。以前に入力した案で記載が欠けている場合は、元の案を履歴に残し、根拠をそろえた新しい案を審議します。

審議を開いたら、担当者は「Findings」「Reasoning」「Rule references」と根拠資料を照合します。「Proposal digest」「Evidence cut」「Evidence digest」で版を特定します。[公開用の抜粋](../node/ARCHIVE.md#裁定の一部を公開する)があれば「Wording for public release」で結論、理由、審査の案内も確認してください。

| Director で確認できる提案   | 確認する対象                                             |
| --------------------------- | -------------------------------------------------------- |
| `REFERRAL_ONLY`             | 紹介先の機関                                             |
| `SET_ADMISSIBILITY`         | 通常上訴を受理できないとする提案と元の裁定 ID            |
| `AUTHORIZE_RECONSIDERATION` | 再審査する裁定、案件の版と許可の範囲                     |
| `SET_ENTRY_STATUS`          | 出場 ID、会場の Node と世代、成績の版、DNS・DNF・DSQ     |
| `MANUAL_OUTCOME_ONLY`       | 手作業で行う内容、根拠資料、取下げを認める場合はその申出 |

## 委員として投票する

1. 「Assigned hearings」で「Case」と「Proposal」の ID を照合し、対象の審議を開く。続きは「More hearings」、取り直すときは「Refresh hearings」を使う。
2. 出席と提案の内容を確認する。外部機関への紹介では、紹介先と送付する資料も照合する。
3. 「Your ballot」で「Yes」または「No」を選び、「Cast ballot」を押す。「Abstain」は規則が棄権を認めた場合に限り選べる。
4. 「Your recorded vote」で自分の選択と投票 ID を確認する。締切前の差替えが認められている場合は、新しい選択肢を選んで「Replace ballot」を押す。

### 委員の交代と利害関係

「Attendance on panel revision」には、現在の委員構成の版、出席記録の人数、自分の出席状況が表示されます。回避の記録がある場合は、その旨も表示されます。委員交代後は審議の版と委員構成の版を照合し、引き継いだ委員の出席を議事録などで確認してください。

- 任期満了や回避による交代では、元の受付番号を確認する。権限のある役員が `ReplacePanelMember` に交代前後の任命、元の委員構成の版、理由と根拠資料を指定する。後任の任命は対象の種目を含む必要がある。
- 利害関係の申告は `RecordConflictDeclaration` で記録し、別の担当役員が回避の要否を判断して `ResolveConflictDeclaration` に残す。
- 現在の資料を確定し、`ConstitutePanel` で同じ合議体の次の版に出席、利害関係と議長を記録する。新しい裁定案について審議を開き、各委員が再度投票する。交代前の票は履歴に残る。

### 投票を締め切って裁定を発行する

締切の権限を持つ役員が「Close voting」を押し、「Ballot revision」の版を確認します。投票権のある出席委員に未投票者がいる場合は、大会の規則が認めた場合だけ締め切れます。「Reason for outstanding ballots」に理由を入力してください。

「Confirm close voting」で確定し、「Closed ballot cut」の ID と「Sealed ballot IDs」を照合します。`CloseBallot` には確認済みの版を使い、全員が投票済みなら `outstandingReason` を省きます。

発行担当者は Node の `ballot-cuts` で ID とダイジェストを確認し、`IssueDecision` に指定します。締切の権限だけで確認できるのは確定した票の概要です。各票の選択は発行権限を持つ役員や、決定票を投じる資格を持つ議長が確認します。

| 規則                         | 判定                                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `UNANIMOUS`                  | 投票権のある委員全員の賛成が必要                                                                                                      |
| `STRICT_MAJORITY`            | 規則に従い、有資格者、出席した有資格者または投票数を分母とする。棄権は `EXCLUDE_IF_RULE_PERMITS` の場合に除き、半数を超える賛成が必要 |
| `RULE_AUTHORIZED_CHAIR_VOTE` | 過半数制で未投票がなく、賛否が同数で各 1 票以上あるとき、議長が根拠条項を示して `RecordCastingVote` に決定票を記録できる              |

## 個人裁定を発行する

大会が個人の判断に委ねた案件は、任命された本人が「Review individual decisions」を開きます。技術代表が不在なら、大会の手続に従い代行者の任命と案件の割当を済ませます。

1. 「Review proposal」で提案と「Decision policy」の版を確認する。「Awaiting advice from」が出たら、指定の役職からの回答を待つ。
2. 「Deciding appointment」で今回の任命を選び、「Issue individual decision」を押す。対象と提案を再確認して「Confirm individual decision」で発行する。
3. 「Issued decision」の ID を控える。書面で異議が届いた場合は別の案件として登録して関連付ける。合議の場合は新しい提案に対して投票する。

Node の `IssueDecision` では本人の任命と現在の世代（`authority.individualAppointmentGeneration`）、協議の ID を指定します。投票 ID の配列は空とし、委員構成、決定票と外部確認の ID は `null` にします。

## 接続や確定に失敗したとき

「Ballot desk」のウィンドウが非表示になると、接続が切断され、未送信の投票内容が消去されます。再接続したら、現在の票を確認してから操作を続けてください。

| 状況                                     | 再開前の確認                                                                                               |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 「Refresh assigned cases」で更新できない | 「Manage assigned cases」で先頭から確認する                                                                |
| 投票や締切の応答がない                   | 再接続し、自分の票または締切の ID を確認する。本人の変更で HTTP 412 になった場合も接続し直す               |
| 案件、任命、提案や投票の版が変わった     | 最新版を開き直し、本人と操作権限、確認した内容との差異を照合する                                           |
| `STORAGE_FAULT`                          | 保存の成否は不明。Node の保存先を復旧し、提案や案件を開き直して裁定 ID と状態を調べる                      |
| 付託時の `REVISION_EXHAUSTED`            | 案件か付託履歴の版が上限に達し、今回は未保存。元の受付番号で直前の記録を確認し、未入力分を紙の受付票に残す |

発行後は[適用・送達と案件の終結](./OPERATIONS.md#案件を関連付けて外部機関に引き継ぐ)を確認します。
