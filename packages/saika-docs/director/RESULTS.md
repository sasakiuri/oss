---
description: Director の成績確認・公表、得点修正、事故報告・用具検査・抗議の記録、資料の保存とデータベース復元を説明します。
---

<!-- SPDX-License-Identifier: MIT -->

# Director 成績・データ保管ガイド

[マニュアルの入口](../README.md)

成績の確認・公表と、その根拠資料・データの保管に使うガイドです。競技から大会への保存は [Director 操作ガイド](./README.md#4-終了して成績を確認する)、競技中の判断と復旧は [運用ガイド](./OPERATIONS.md) を参照してください。

| やりたいこと                           | 参照先                                                                                                          |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 成績の状態を確認し、公表する           | [結果の確認と公表](#結果を確認して公表する)                                                                     |
| 成績一覧を印刷・PDF 保存する           | [成績一覧の印刷](#成績一覧を印刷する)                                                                           |
| 団体の構成と合計点を確認する           | [団体成績の確認](#団体成績を確認する)                                                                           |
| 資料に基づいて得点を修正する           | [得点修正](#資料に基づいて得点を修正する)                                                                       |
| 事故報告・用具検査・失格判定を記録する | [事故報告](#事故報告を記録する)、[用具検査](#競技後の用具検査を記録する)、[失格判定](#失格判定と撤回を記録する) |
| 別の記憶元の記録を保存・照合する       | [独立バックアップ](#独立バックアップを保存印刷照合する)                                                         |
| 配布・保管用の資料を保存する           | [成績冊子と証拠資料](#成績冊子と証拠資料を保存する)                                                             |
| Director のデータを保存・復元する      | [バックアップと復元](#director-のバックアップと復元)                                                            |
| 抗議・上訴の受付と裁定を記録する       | [抗議・上訴台帳](#抗議上訴の受付と裁定を記録する)                                                               |
| 抗議・上訴の書類を用意する             | [公式 PDF の準備](#抗議上訴の公式-pdf-を準備する)                                                               |

## 結果を確認して公表する

大会の種目を選び、「Results」を開きます。予選の成績行と公表パネルは別の状態を表示します。

予選の通常順位に入るのは、参加区分が `COMPETING` で失格などの対象になっていない選手です。`RPO`、`MQS`、`OOC`、`DNF` は得点を保持し、順位欄に区分を表示します。`DNS`、`DSQ`、`DQB`、`AD-DSQ` の公表得点は「—」で表示します。参加区分は参加者の「Entry」で確認してください。

- 成績行の「Published」：大会へ保存され、確認対象になった成績。公式公表済みという意味ではない。
- 成績行の「Confirmed」：「Confirm」で確定した成績。RTS 承認と公式公表は別途必要。
- 「Publication」：暫定掲示、抗議受付、公式公表の状態を確認する場所。

予選では次の順に確認します。

1. 「Results」で対象の射群または「All」を選び、成績を確認して「Confirm (件数)」で確定する。
2. 「RTS verification」で [成績の照合と承認](#rts-照合と承認を記録する) を行う。承認はその時点の成績一覧に対応する。
3. 暫定結果を実際に掲示した後、「Publication」に担当者、掲示先、掲示時刻を入力し、「Record preliminary posting」を押す。
4. 「Score protest ends」で受付期限を確認する。初回の掲示では、実際の掲示時刻を基に期限を計算する。得点への抗議は「Score protests」で参照番号を入力して「Register」を押す。裁定後は「Resolve」を開き、担当者と裁定内容を入力して「Append resolution」で記録する。
5. 「Official publication blockers」を確認し、必要な確認・承認・抗議処理を完了する。受付期間の終了後、「Publish official results」を押し、状態を確認する。

掲示の記録が済むまでは、抗議の受付期限は未設定です。同じ版を再配布したときは、最初の掲示時刻と期限が引き続き有効です。

同じ種目の公表記録を別の担当者が先に更新すると、「Publication」に自分が確認した版と最新の版が表示されます。成績行の変更は「自分の成績表 → 掲示済みの成績表」の順に表示されます。順位の比較欄で「Unranked」は順位対象外を表します。「Added since your review」以降の記録で、担当者、掲示先、参照番号を確認してください。確認後に「Use reviewed journal」を押すと、公表の要否を判断できます。以前の版で成績行が保存されていない場合は、掲示の参照番号から原本を確認してください。

公表の応答を受け取れなかった場合、同じ担当者が同じ依頼を再送できます。「Publication recorded at journal revision」には、初回の公表を記録した台帳の版が表示されます。現在の掲示や訂正の状態は、その下の「Status」で確認してください。現在の状態を取得できなかったときは「Reload journal」で読み直せます。再送によって掲示時刻や抗議の受付期限が変わることはありません。

掲示画面に複数の成績があるときは、「Display order」で順位順（Rank）と表示名順（Name）を切り替えられます。表示名順でも、各行の「Rank」欄で順位や参加区分を確認してください。

暫定掲示後に成績が変わったら、訂正版を掲示し、「Record revised posting」で掲示先と時刻を記録します。「Score protest ends」が「Under review」の間も届いた申告を記録できます。未決の抗議があると、掲示画面と印刷用の成績一覧に「Protest pending」と表示されます。公式公表は期限の判断が済むまで保留します。

署名済みの裁定書を受け取ったら、「Deadline ruling for this posting」に期限を UTC で入力します。裁定した機関、採用規則の条項、判断理由、文書の参照番号、記録者を転記し、「Record signed ruling」を押します。元の期限を維持する裁定も同じ手順です。「Append-only history」で初回の期限、訂正の掲示時刻、裁定の内容を確認できます。公式公表後の訂正は大会の訂正手順に従ってください。

決勝は「Results final」を開きます。順位、RTS 承認、即時抗議の裁定、氏名・国名などを確認し、「Declare RESULTS ARE FINAL」で宣言を記録します。予選の暫定掲示・受付期間とは別の手順です。

抗議の受付詳細、書面・上訴、裁定履歴は [抗議・上訴台帳](#抗議上訴の受付と裁定を記録する) で管理します。

追加の公表条件で事故報告や用具検査が未完了と表示された場合は、[事故報告](#事故報告を記録する)・[用具検査](#競技後の用具検査を記録する) の記録を確認します。銃器故障の未完了案件も予選成績の公表を止めます。競技終了前の記録と画面の制約は [予選の銃器故障](./OPERATIONS.md#予選の銃器故障を記録する) を参照してください。

三姿勢の切り替え忘れによる無効弾（`NULLIFIED_POSITION_EXTRA`）も観測資料の確認対象です。未確認の間は成績公開を保留します。制御画面の「Target observation evidence」で対象資料を確認します。「Target observation review (N pending)」で担当者・根拠を付けて確認を記録してください。得点変更がなければ「No score change after official review」を使います。決勝の余分な射撃に対する ISSF 6.17.1.14(l) の減点は自動適用しません。Jury の判断がある場合は、確認とは別に [得点修正](#資料に基づいて得点を修正する) の `DEDUCTION` で記録します。

### 公表した成績の配布を記録する

予選は「Publication」、決勝は「Results final」で「Result distribution notices」を開きます。「Published edition」で公表した版、「Distribution channel」で連絡手段を選んでください。その経路での配布を大会が公式掲示と定めている場合は「Official posting on the designated channel」を選び、指定の根拠を入力します。選手への参考メールや観客に渡す控えには「Information copy」と表示されます。

「Download recipient notice」で通知文を保存できます。通知文には公表の目的、版番号、公表 ID、成績一覧の版、連絡手段、配布区分（公式掲示または参考配布）、確認時点の状態が入ります。メール本文や印刷物に使い、必要に応じて同じ版の成績一覧を添えてください。

Director で保存した通知文には「Notice file SHA-256」に照合用の値が入ります。別の時に保存した通知文は、そのファイルの SHA-256 を入力してください。事務局が別途作成した通知では空欄にします。実際に配布したら、受取人、配布日時、送信控えや掲示記録の参照を入力し、「Record completed delivery」を押します。古いメールを差し替えた場合は元の配布記録を開き、「Copy follow-up」で「Replacement sent」と差し替え先の版を選びます。回収できない印刷物には「Copy cannot be recovered」を選んでください。対応した日時と記録の参照を入力し、「Record follow-up」で保存します。

### RTS 照合と承認を記録する

予選・決勝とも、種目の「Results」→「RTS verification」を開きます。表示された対象成績を、標的の印刷物や独立した記憶元の記録と照合します。

1. 対象選手の「Review」を押し、「Independent source」で資料の種類を選ぶ。「Source reference / printout ID」に、その資料を特定できる参照番号を入力する。
2. 「Score comparison」で一致、不一致、比較不能の結果を選ぶ。手動修正がある場合は内容を確認し、「Reviewed all … manual intervention(s)」にチェックを付ける。
3. 「RTS Jury member」に確認者を入力し、「Append verification check」で記録する。対象を順に確認し、「Required individual checks」の件数と「Approval requirements」を確認する。
4. 必須の確認が完了したら、「Approving RTS Jury member」と「Accuracy statement」に承認者と確認内容を入力する。下記の署名方法を選んで「Approve this result-list revision」を押し、「RTS Jury approval」が「Current」になったことを確認する。

「Other evidence (audit only)」、不一致、比較不能は確認記録として保存されますが、承認に必要な一致確認にはなりません。資料や得点を確認・修正してから照合し直します。成績変更で「Stale」になった場合も再照合が必要です。団体の照合が必要な場合は、[EST backup](#独立バックアップを保存印刷照合する) で現在の団体成績を照合します。

参加区分の変更も予選成績の版を更新します。参加区分を版に含めていなかった旧版の確認・承認は、更新後に再照合・再承認が必要です。

「Signature method」で承認の記録方法を選びます。

- 「Personal signature / manual confirmation」：サインイン中は本人署名となり、「RTS Jury (result approval)」の役割が必要。[担当者の登録](./OPERATIONS.md#担当者の登録とサインイン) で確認する。未サインインなら手動確認として記録する。
- 「Record an external signature」：外部で取得した署名を記録する。署名済み資料の参照を入力し、未サインインなら記録者も入力する。

サインインが必須の運用では、どちらの方法も先にサインインします。

### 種目ごとの公表条件を設定する

追加の確認を公表条件にする場合は、承認前に「RTS verification」→「Event review settings」を開きます。

1. 「Settings source」で設定元を選ぶ。「Follow shared defaults」は全体設定に従い、「Fixed for this event and round」は種目・ラウンドごとに固定する。
2. 固定する場合は、着弾資料、事故報告、用具検査、抗議台帳、決勝の復旧など、必須にする確認を選ぶ。
3. 「Responsible official」と「Reason for these event settings」に担当者と理由を入力し、「Save event settings」で保存する。設定と「Event setting history」を確認する。

固定した項目は [Director 全体の運用設定](./OPERATIONS.md#開始前の運用設定) を変えても追従しません。サインイン中の変更には RTS Jury の役割が必要です。設定や全体の既定値が他の操作で変わった場合は、「Reload event settings」で読み直してから保存します。

保存後は成績一覧の再承認が必要で、暫定掲示済みなら改訂版の掲示も記録します。この設定の変更だけなら、個々の照合記録は維持されます。公式公表・決勝の最終宣言後は、この設定を変更できません。

### 抗議・上訴の受付と裁定を記録する

大会の種目にある「Protests and Appeals」を開きます。

1. 「Lodge」を押し、「Type」で口頭、書面、決勝の即時口頭、上訴の区分を選ぶ。上訴では「Parent protest」で元の抗議を指定する。
2. 件名、内容、申立人、受付担当者と実際の受付日時を入力する。日時は PC のローカル時刻で入力し、納付額が未確認なら空欄にする。書面・上訴では判断の起点時刻と様式の参照番号も記録する。
3. 「Record」で保存し、受付情報の不足や期限に関する表示を確認する。保存できたことだけでは、受理条件を満たしたことにはならない。
4. 対象記録の「Action」で Jury への付託や裁定を選び、担当者、実際の日時、内容、規則の参照を入力して「Append action」を押す。認容は `DECIDED_UPHELD`、一部認容は `DECIDED_PARTLY_UPHELD`、棄却は `DECIDED_REJECTED` を選ぶ。
5. 裁定後に必要な納付金の処理を記録し、確認が完了したら「CLOSED」を追記する。履歴と状態を確認する。

裁定は1件につき1回だけ記録できます。「CLOSED」後は追記できません。裁定の記録前と案件を閉じる前に、対象と内容を確認してください。

台帳の裁定で得点は自動修正されません。変更が必要なら [得点修正](#資料に基づいて得点を修正する) を行います。公式書類は記録の「Print operational copy」から [PDF の準備](#抗議上訴の公式-pdf-を準備する) へ進みます。

台帳と「Publication」の「Score protests」は別の記録です。両方に登録した案件はそれぞれに処理結果を記録します。「Complete protest cases」を必須にした運用では、裁定済みの `DECIDED` も公表を止めるため、台帳の確認を完了して閉じます。公表画面を開き直し、残る未完了項目を確認してください。

## 成績一覧を印刷する

大会の種目に成績を保存してから操作します。競技中の Lane の記録を印刷する場合は、[Lane の印刷手順](../lane/README.md#記録を印刷する) を使います。

1. 「Championships」で大会と種目を選び、「Results」を開く。予選では「Relay」で対象の射群、または全射群の「All」を選ぶ。
2. 「Print」を押し、別ウィンドウに表示された種目・射群・選手・得点を確認する。予選では公表状態と抗議受付期限も確認する。
3. 印刷画面の「Print」を押し、OS の印刷ダイアログで出力先を選ぶ。PDF 保存が選べる環境では、ファイルとして保存できる。
4. 用紙と改ページを確認して出力し、「Close」で印刷画面を閉じる。

成績や公表状態を変更した場合は、印刷画面を開き直します。印刷だけでは成績の確定・承認・公表は行われません。

個人決勝も「Results」の「Print」から出力します。混合団体決勝の成績表には、この印刷ボタンはありません。決勝帳票の発数構成などの制約は [帳票仕様](../common/PRINT_SPEC.md#director-の決勝成績一覧)、大会全体の出力は [成績冊子の保存](#成績冊子と証拠資料を保存する) を参照してください。

| 困ったとき                         | 確認すること                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 「No results」や「No result data」 | 大会・種目・射群を確認し、[競技終了時の成績保存](./README.md#4-終了して成績を確認する) が完了したか調べる       |
| 印刷画面を開けない                 | エラーを確認する。元の「Results」で成績を読み込めることを確認してから、再度「Print」を押す                      |
| 得点や順位が想定と異なる           | 対象選手、参加区分、裁定履歴を確認する。得点修正は [資料に基づく修正手順](#資料に基づいて得点を修正する) を使う |

## 団体成績を確認する

予選の団体成績には、各選手の予選成績を初めて保存した時点の団体 ID、団体名、国コード、登録上の性別を使います。その後の名簿編集や CSV の再取込でも、保存済みの得点は別の団体に移りません。保存時に団体 ID が空欄だった選手の得点も、あとから入力した団体の合計には加わりません。

旧版で保存した成績には、データベース更新時の名簿を使います。「Members」で「Individual result reference」を開いてください。「Team entry from the roster at database upgrade」と表示される選手は、大会で使った名簿と照合します。成績が未着の選手は現在の名簿で確認できます。[参加者の入力](./README.md#参加者の入力と貼り付け)

1. 種目の「Results」→「Team results」を開く。
2. 集計形式の選択欄で「3-member Team」または「Mixed Team pair」を選ぶ。
3. 「Members」、「Total」、「Checks」で構成員、合計点、確認事項を読む。登録や個人成績を修正した場合は「Refresh」で再計算する。

「Members」の「Individual result reference」を開くと、その選手の集計に使った個人成績の ID と版を確認できます。個人成績の訂正後は「Refresh」を押してください。合計点が変わらない訂正でも、団体の同点判定には訂正後の内訳が使われます。団体の照合記録には、構成員全員の成績 ID と版が残ります。構成員の版が変わった場合や、以前の照合記録に版がない場合は、正式承認の前に現在の成績で照合し直してください。

Saika は次の構成条件を検査します。

- 「3-member Team」：3人で、登録された性別が同じ。性別の未指定は不可。
- 「Mixed Team pair」：2人で、登録上の性別が `M` と `F` の1人ずつ。
- 共通：全員が `COMPETING` で同じ国コードを持ち、順位付けできる個人成績がある。入力した団体名も揃える。

規定の人数がそろっていない場合や個人成績が未着の場合は、「Total」に「Incomplete」と表示され、団体に順位は付きません。「Members」で未着の成績を、「Checks」で人数や構成の不足を確認してください。記録済みの 0 点は合計に含まれます。

「Eligible」は構成と成績の条件を満たした状態です。承認・公式公表済みという意味ではありません。

「Unresolved tie — same rank」や Jury の確認を求める表示がある場合は、同点処理の根拠を権限者が確認してください。

混合団体決勝では「Results」に団体別の成績を表示します。各選手の得点と、[決勝進行](./OPERATIONS.md#決勝の進行) で記録した順位を確認します。

## 資料に基づいて得点を修正する

個人成績の行にある天秤ボタンを押すと、「Scoring decisions — 選手名」が開きます。対象の選手と元得点「Source score」を確認します。裁定反映後の得点は「Projected score」に表示されます。

減点やミスなどの裁定は「Append official decision」で種類と対象を選び、規則の参照、公開備考、担当者を入力して「Append decision」で記録します。記録後は「Decision history」と反映後の成績を確認してください。

誤った裁定は「Revoke」で対象を選び、担当者・規則の参照・撤回理由を入力して「Append revocation」で撤回します。

着弾の得点や射順を修正する場合は、裁定済みの調査資料を関連付け、次の順で操作します。

1. 「Restore or correct shots from Jury evidence」を開き、担当者、確認内容、「Linked Jury evidence」を入力する。資料の候補がなければ、[標的調査の手順](./OPERATIONS.md#調査資料を残す) で大会・競技との関連付けと Jury の判断を確認する。
2. 「Action」で置換または欠落射の挿入を選び、「Shot number」に1始まりの射順を入力する。修正点と「Evidence / IR reference」を入力する。
3. 「Preview corrected result」で変更される全射と、減点前の合計を確認する。
4. 選手、資料、変更位置を確認してチェックを付け、「Apply confirmed correction」を押す。
5. 履歴の「Active」、修正後の成績、再確認が必要な項目を確認する。

得点は点単位で入力します。整数点は0〜10、小数点は0.0〜10.9、ヒット採点は1または0です。欠落射の挿入は以後の射順をずらし、末尾の1発を集計から外します。元の着弾記録は変更しません。

プレビュー後に入力や根拠が変わった場合は、再度プレビューしてください。修正を撤回する場合は担当者と理由を入力し、「Withdraw correction using the official and reason above」を使います。適用・撤回後は RTS 承認、公表状態、決勝の順位再確認を見直します。

## 事故報告を記録する

大会の種目で「Incidents」→「Range Incident Reports」を開きます。中断・故障・裁定の根拠を記録する台帳です。

1. 「New incident report」を押す。「IR serial number」に種目内で重複しない報告番号を入力する。
2. 発生日時、射群・射座、対象選手、事実、規則の参照、作成担当者と役割を入力し、「Create report」で保存する。
3. 対象報告の「Append audit entry」で「Add official sign-off」を選び、役割と担当者を入力して「Append entry」で確認を記録する。「Sign-off coverage」で記録済みの役割を確認する。
4. 「Print operational copy」で報告を開き、内容を確認して出力する。実際に写しを届けた後、「Record copy forwarding」で宛先と担当者を入力して「Append entry」を押す。「Forwarded」を確認する。

裁定と対応付けるには、[得点修正](#資料に基づいて得点を修正する) の「Incident report #」に同じ報告番号を指定します。「Decisions needing an active registered IR」が残る場合は、参照番号の未入力、未登録、報告の無効化を確認してください。報告の登録だけでは得点を変更しません。

元の事実は保存後に編集できません。補足は「Add audit note」で追記します。元の事実が誤っている場合は、担当者と理由を入力して「Void report」→「Append void entry」で無効にし、別の報告番号で作成し直します。無効化は取り消せないため、実行前に対象を確認し、関連する裁定の参照も見直してください。

## 競技後の用具検査を記録する

大会の種目で「Equipment Control」を開きます。対象者への通知や用具の検査は現場で実施し、その結果を次の順で記録します。

1. 「Select athletes for testing」で選定の根拠、担当者、確認内容と対象選手を指定し、「Record selection」で保存する。選手は手動で選び、抽選方式を選んだだけでは抽選されない。
2. 対象選手の「Record written notice」で、実際の通知方法、通知の参照番号、担当者と内容を記録する。
3. 「Outcome」で結果を選び、検査項目、実施者、監督する Jury、確認内容を入力して「Record test result」を押す。「Did not report」は通知の記録後に選べる。
4. 不合格・不参集の場合は「Confirm failed test / non-report」を開く。校正資料の参照、確認する Jury の氏名・役割・確認内容を入力し、「Confirm test and procedure」で記録する。
5. 状態と「Audit history」を確認する。「Separate disqualification action required」が出たら「Copy reference」で根拠の参照を控え、次節の失格判定を別途記録する。

用具検査の記録だけでは成績に失格を反映しません。検査を必須にした公表条件では、検査や判定が未完了の間は公表できません。保存できない場合はエラーに従い、検査項目、通知、確認者の役割を見直します。衣服・テーピングの検査では、画面に表示される同性審判員の確認も必要です。

## 失格判定と撤回を記録する

権限者の判断に基づく失格は、大会詳細の「Championship records」→「Athlete sanctions」で記録します。先に参加者を登録し、対象者と影響する種目を確認してください。

1. 「Recording official」と「Identity-link statement」に担当者と本人確認の根拠を入力する。「Reconcile ISSF IDs」で登録 ID を照合する。ID のない選手は「Manual identity」で氏名と該当する種目の登録を選び、「Create identity」で保存する。
2. 対象者に関連付いた種目・参加者を確認し、「Record sanction」を開く。
3. 「Classification」と「Source event」で区分と対象種目を選び、担当者、判断資料の参照、規則の参照、公開備考を入力する。用具検査に基づく DSQ は「Authority basis」で「Post-competition equipment check」を選ぶ。「Authority reference」に控えた参照を入力する。
4. 対象範囲を再確認して「Record DSQ」などの区分に応じたボタンを押す。「Active sanctions」と各種目の成績を確認する。

`DSQ` は指定種目の全ラウンド、`DQB`・`AD-DSQ` は大会内でその選手に関連付けた全種目へ反映します。氏名が同じという理由だけで別人の登録を関連付けないでください。

手動で本人確認した後に出場登録の ISSF ID を変更すると、該当する種目に「Review the identity link for this entry.」と表示されます。「ISSF ID when linked」と「Current entry ISSF ID」を本人確認資料と照合してください。ISSF ID の一致を根拠に関連付けた登録では、担当者と理由を記録して関連付けを解除してから、出場登録の番号を訂正します。訂正した出場登録を、本人確認を終えた選手に関連付けてください。

同じ選手を二重に登録した場合は、両方の申込書と種目を照合してください。「Recording official」に担当者を入力し、「Correct identity link」を開きます。「Event entry to correct」で訂正する種目の登録を選び、「Current identity」に表示される人物 ID を確認してください。「Correct identity」で確認済みの人物 ID を選びます。「Correction reason and source」に理由と資料を入力し、「Save correction」を押してください。「Identity link corrections」で訂正前後の人物 ID、担当者、理由を確認できます。元の種目登録と、そこに記録された成績は残ります。

撤回は「Active sanctions」の対象で「Revoke」を押し、担当者、判断資料・規則の参照、公開する撤回理由を入力して「Confirm revocation」で記録します。元の得点と判断履歴は残ります。適用・撤回後は成績、公表状態、RTS 承認を再確認してください。

## 独立バックアップを保存・印刷・照合する

ここでの独立バックアップは、成績と照合するための別の記憶元から得た射撃記録です。Director 自体を復元する手順は [バックアップと復元](#director-のバックアップと復元) を参照してください。

種目の「Results」→「EST backup」（画面によっては「EST backup verification」）を開きます。原資料の保存・印刷に、成績照合や確定は不要です。

1. [取込形式](./EST_BACKUP.md) に合わせて資料の形式を選び、「Import JSON / CSV」または「Import delimited file」で取り込む。任意列の CSV／TSV は列名と区切り文字を指定する。
2. 「Retained source files」にファイル名と件数が表示されたことを確認する。原文、読み取った全レコード、列の対応が保存され、元ファイルの移動後や再起動後も利用できる。
3. 「Print source」を開き、必要なら「Include original source text」を選んで印刷する。
4. 照合する場合は「Use source records」で資料を読み込み、「Result kind」と「Comparison key」を合わせる。比較内容と担当者を入力し、「Compare and retain」を実行する。
5. 差異や未確認項目を調べる。保存・照合の成功だけでは RTS 承認や公式公表にはなりません。

原資料の読み出し時は整合性が検査されます。取り込んだ数値を編集すると元資料との関連付けが解除され、手入力資料として扱われます。機器・記憶媒体が主 EST コンピューターから独立していることは、実構成で確認してください。保存資料は大会の証拠エクスポートと DB バックアップにも含まれます。

照合キー、射順・シリーズ順の明細、比較結果の意味は [独立バックアップの取込形式](./EST_BACKUP.md) にまとめています。

### 更新される原資料を自動取得する

独立した記憶元がファイルを定期的に更新する場合は、同じ「EST backup」内の「Continuous backup capture」を使います。読取先は種目ごとに保存されます。

1. 「File layout」と、必要な場合は列の対応を [取込形式](./EST_BACKUP.md) に合わせる。
2. 「Check interval (seconds)」に確認間隔を1〜300秒の整数で入力する。既定は5秒である。
3. 「Snapshot mode」を選ぶ。「Two identical reads」は同じ内容を2回続けて読めた場合に保存する。「Complete files」は読めた内容を毎回検査するため、書出し側が完成したファイルへ一括で置き換える場合だけ選ぶ。
4. 再起動後も取得を続けるなら「Resume automatically after restarting Director」にチェックを付ける。「Choose source and start capture」でファイルを選ぶ。
5. `READY` と「Last retained」、および「Retained source files」に保存資料があることを確認する。印刷・照合にはその資料を使う。

- `WAITING`：保存条件を満たす読み取りを待っている。「Two identical reads」では次の確認を待つか「Check source now」を使う。
- `ERROR`：表示された原因を確認し、ファイルの場所・読取権限・入力形式を直す。取得中なら次の定期確認で再試行する。
- 「Stop capture」：自動取得を停止する。再起動後の自動再開も止まる。「Resume saved source」で保存済み設定から再開する。
- 「Forget saved source」：停止後に読取先の設定を削除する。すでに保存した原資料は残る。

同じ内容の再確認では資料を重複保存しないため、「Last retained」が変わらない場合もあります。ファイルの移動や読取条件の変更は、設定を確認してファイルを選び直します。自動取得だけでは成績を照合・確定・公表できません。すべての着弾の収録や記憶元の独立性も別に確認します。開始条件として使う場合は [自動取得の開始前検査](./OPERATIONS.md#独立バックアップの自動取得を開始条件にする) を設定します。

## 成績冊子と証拠資料を保存する

保存する目的に応じて出力を選びます。

| 目的                                                | 開く場所                                          |
| --------------------------------------------------- | ------------------------------------------------- |
| 確認・認証した成績冊子を配布する                    | 大会の「Championship records」→「Results Book」   |
| 大会の成績、裁定、調査資料などを保存する            | 大会詳細の「Export evidence」                     |
| Director のデータベース全体を復元できる形で保存する | 「Settings」→「Backups」→「Operational archives」 |

成績冊子を作る前に、必要な結果公表と役員の登録を済ませます。「Championship official appointments」で「Role」、氏名、記録者、任命の根拠を入力し、「Record appointment」で登録します。本人がサインインして署名する場合は「Signing account (optional)」でその人のアカウントを関連付けてください。認証が必須の運用では、役員登録に管理者権限が必要です。

記録を申請する場合は「2. Record claims and verification」を開きます。「Officially published result」で対象の公表結果を選び、記録の種別、比較する記録の得点、申請者、達成日時を入力して「Create record claim」を押します。比較する記録を上回っても、この時点では申請中です。

技術代表は、会場、参加資格、用具検査記録、適用規則など、確認に使った資料の番号と判断理由を「Action statement」に入力して「TD confirm」を押します。提出を記録する担当者は「Actor for other actions」に氏名を入力し、提出先と根拠を書いて「Record submission」を押します。技術委員会から認定の決定を受けたら、決定書の参照を「Technical Committee reference」に、決定内容を「Action statement」に入力して「Verify」を押します。各段階の記録者、日時、確認文、決定書の参照は申請の「Claim history」で確認できます。

申請元の公表結果や参加資格が変わり、現在の結果と一致しなくなると、申請に「Review the current Official result」と表示されます。認定済みの申請でも、新しく作る冊子の記録一覧からは外れ、その版の認証は保留になります。過去の認定内容は申請履歴と当時の認証済み冊子で確認できます。

成績冊子は次の順で作成します。

1. 「Generate, certify and export Results Book」で作成者を入力し、「Generate book version」を押す。
2. 表示された未完了項目を確認する。元の成績や登録情報を修正した場合は、新しい版を作成する。
3. 「Signer statement」を入力し、必要な署名を「Sign」または「Record signature」で記録する。「Personal signature」は関連付けた本人がサインインして実行する。外部で取得した署名を記録する場合は「Record an external signature」を選び、記録者と署名済み資料の参照を入力する。
4. 確認者と確認文を入力して「Save PDF for review」で校正用 PDF を保存する。内容と版番号を確認し、ファイルの SHA-256 を画面の「PDF SHA-256」と照合する。確認文や内容を直す場合は新しい版を作成する。
5. 照合した版の「Certify」を押し、`CERTIFIED` を確認する。
6. 「Export HTML」、「Export PDF」、「Export JSON」から選んで保存し、出力した版と内容を確認する。

認証前に署名役員の任命が変わると、その版には「Signer appointments changed」と表示されます。同じ人を再任した場合も、新しい版を作成し、必要な役員全員から署名を集め直してください。以前の署名は元の版で確認できます。

保存結果は各版の「Export history」で確認できます。校正用 PDF の作成・保存は「Review PDF」と表示されます。失敗した行には「Failed」と理由が表示されます。校正用 PDF を再保存するには「Save PDF for review」を、配布用 PDF を再保存するには「Export PDF」を押してください。正常に保存できた行には「Saved」とファイルの SHA-256 が表示されます。「Completion unconfirmed」のまま Director が終了した場合は、保存先のファイルを確認してください。

配布用の JSON、HTML、PDF には署名者の氏名、役職、確認文、署名時刻、署名方法が載ります。署名資料の参照や内部アカウント ID は事務局の署名記録に残ります。旧版の PDF に非公開の署名情報が含まれる場合、Director はその PDF の再配布を止めます。事務局で該当する版を確認し、新しい版を作成して署名と認証を受けてください。

冊子の配布を撤回する正式な決定を受けたら、該当する版の「Withdraw this edition」を開きます。決定者、署名済みの決定書の参照、理由を入力し、「Record withdrawal」を押してください。サインイン中は担当者名が自動で記録されます。手動運用では記録者名を入力します。

撤回した版には「WITHDRAWN」と決定の詳細が表示され、配布用ファイルの保存が止まります。最新版を撤回すると「No current certified edition」と表示されます。過去の版を照合するには「Save archive PDF」を使います。校正用 PDF を保存して認証した版は、撤回後も同じファイルを取得できます。「Export history」には控えの保存が「Archive PDF」と表示されます。すでに配布した冊子の受取人には、大会事務局から撤回を連絡してください。

撤回した版の受取人に訂正を知らせた後、「Correction notices」を開きます。通知先と連絡手段、通知した日時、通知の控えの参照を入力してください。「Limits on recovering distributed copies」には、回収できた範囲と、転送済みのファイルや印刷物など所在を確認できないものを記入します。「Record issued notice」を押して、事務局の記録に保存してください。複数の手段で連絡した場合は、それぞれの通知を追記できます。

受取人に冊子の状態を知らせるには、該当する版の「Download status notice」で JSON を保存します。通知には、その冊子の ID、確認時刻、その時点の公開状態、状態の版、現行の冊子 ID が入ります。現行版がない場合、`headPublicationId` は `null` です。決定書の参照と記録者名は Director の撤回記録で確認できます。後日照会を受けたら、新しい通知を保存してください。

事務局が照会を受け付けるには、Director と同じ端末の事務用 Node に公表履歴の読取元を登録します。更新した Director で大会を開き、Node の `meetId` が大会 ID と一致することを確認してください。配布物のルートで次のコマンドを実行します。

```sh
node packages/saika-node/src/publication-source.mjs --database /path/to/saika.db --meet CHAMPIONSHIP_UUID
```

出力された `directorPublicationSource` を Node の設定に追加して再起動します。受取人には `publication-reader` 権限を登録してください。データベースを復元してファイルが入れ替わると照会は止まります。事務局は認証・撤回の履歴を照合し、現行のファイルを再登録してください。

v3 の公開状態を照会できる大会では、冊子の受取人も再確認できます。大会事務局から受け取った閲覧用の登録ファイルと冊子の ID を用意し、Saika Node 配布物のルートで次のコマンドを実行してください。

```sh
node packages/saika-node/src/publication-status.mjs --reader reader.json --publication BOOK_UUID --notice saved-status.json
```

`BOOK_UUID` を冊子の ID に置き換えます。保存した通知がない場合は `--notice saved-status.json` を省略します。`CONFIRMED` のときは `status.currentStatus` を確認してください。`WITHDRAWN` は撤回済みです。`UNCONFIRMED` のときは、最後の通知を `lastKnown` で確認できます。`lastCheckedAt` は最後に照会できた時刻です。一度も照会できていない場合は `null` です。`--watch` を付けると、切断後も照会を繰り返します。大会が公開状態の照会先を用意していない場合は、事務局に最新の通知を依頼してください。

役員の氏名や所属を探すには、保存した HTML をブラウザーで開き、ページ内検索に登録時の表記を入力してください。

冊子の作成を始めると、その大会の版番号が予約されます。途中で作成が止まると、その番号は欠番になります。署名前に版番号と「Book ID」を確認してください。配布用 PDF では「Results Certification」で同じ ID と版番号を照合できます。

新しく認証した版の「Export PDF」では、校正用 PDF とバイト単位で同じファイルを保存します。PDF の「PDF prepared」は校正用 PDF の作成時刻です。認証時刻は HTML の表紙または JSON で確認できます。この機能の導入前に認証された版では、保存済みの冊子データから PDF を再生成します。後日、訂正版の有無を確認するには、その版番号を大会事務局に伝えてください。掲示画面の更新が途切れた場合は、「Last successful update」と「Result list revision」で最後に取得した成績一覧を特定できます。

サインインを必須にしない運用で、未サインインのまま「Personal signature」を使うと手動確認として記録されます。外部署名も本人のサインインとは区別して保存されます。

証拠資料は大会詳細の「Export evidence」で JSON ファイルへ保存します。出力完了の通知とファイルを確認し、対象大会・保存日が分かる形で保管してください。証拠資料の JSON は、[データベース復元](#director-のバックアップと復元) には使用できません。

## Director のバックアップと復元

「Settings」→「Backups」→「Operational archives」を開きます。更新前や大会の登録・結果確認後など、残したい状態でバックアップを作成してください。

更新後の初回起動でデータベースの移行が中断した場合は、更新した Director を起動し直してください。Director は保存済みのデータベースのバージョンを確認し、未完了の移行をやり直します。起動後に大会と公表履歴を確認してください。

### バックアップを作る

1. 「Create verified backup」を押し、保存先を選ぶ。
2. 「Verified database backup created」の通知と `.db` ファイルを確認する。
3. 保存したファイルを、運営用 PC の故障時にも取り出せる場所へ保管する。

バックアップ時にデータベースの整合性と、取込済み原本のサイズ・SHA-256 を検査します。大会・成績・取込済み資料と原本ファイルに加え、データベースに保存された設定と担当者アカウントも `.db` に含まれます。各 Lane のローカルデータと外部ブローカーの保存内容は含みません。

以前の保存形式からの初回起動では、`saika.db` と同じ場所の `evidence-files` にある原本をデータベースへ取り込みます。移行前は両方を一緒に保管してください。原本の欠落・破損で移行が停止した場合は、元の `evidence-files` を戻して再起動します。移行失敗時はデータベースの変更を取り消し、元の原本ファイルは削除しません。

### バックアップから復元する

復元は現在のデータベース全体を置き換えます。進行中の競技では行わず、現在の状態も先にバックアップしてください。

1. 「Inspect restore candidate」でバックアップの `.db` ファイルを選ぶ。
2. ファイル名、大会数、互換性の検査結果を確認する。エラーがあれば、表示された原因を解消する。
3. 再起動後に置き換わることを確認してチェックを付け、「Stage restore」を押す。
4. 「Restore pending for the next Director restart」を確認し、Director を再起動する。
5. 大会・種目・成績と接続設定、取込済み原本の書き出しを確認する。認証が必須なら、バックアップ時点のアカウントとパスワードでサインインする。競技の再開前には各 Lane の実際の状態も確認してください。

再起動前なら「Cancel pending restore」で取り消せます。適用時には置き換え前のデータベースも復旧用コピーとして保存されます。新しい版で作成したデータベースなど、互換性のないファイルは復元できません。

原本の記録だけを含む旧形式のバックアップは、復元前の検査で拒否します。原本が残る元の PC で Director を更新し、新しいバックアップを作成してください。原本を取り込んだ記録がない旧バックアップは、この制限の対象外です。

## 抗議・上訴の公式 PDF を準備する

1. 種目の「Protests and Appeals」で記録を選び、「Print operational copy」を開く。
2. 書面抗議・上訴では「Transfer values to a protest or appeal form」を開き、タイムゾーンを指定する。初期値は UTC、日本では `Asia/Tokyo` を使える。
3. 各項目を確認し、必要な種目名・Jury 名・国名・受付担当者を補う。受付日時は実際の受付記録を使い、未記録の時刻や納付額は手動で確認する。
4. 「Complete official PDF and check submission materials」で不足欄を補い、公式原本を選ぶ。対応原本は Form P／AP の`Edition 2025 (Second Print 07/2026)` である。
5. 「Check completion through」で提出・受領・裁定と通知の確認段階を選び、実際の書類の署名と添付資料を確認する。
6. 「Export draft official PDF」で下書きを保存し、両ページを確認して必要な署名をする。日本語などには、その文字を収録した TTF／OTF フォントを指定できる。

この補足入力は一時的で、台帳・裁定・結果承認を変更しません。入力の変更で署名・添付のチェックは未確認に戻り、画面の再読込で補足入力は消えます。

一部認容の二択への転記、会議・通知時刻、署名などは人が確認して完成させます。文章が欄に収まらない場合は、短くして添付資料を参照してください。

原本は変更されず、PDF の署名欄は空欄のままです。未完了でも下書きは出力できますが、出力だけで署名・提出・受領は行われません。添付資料は別途用意します。上訴には元の公式抗議様式を添付し、Director の運用記録の印刷物で代用しないでください。
