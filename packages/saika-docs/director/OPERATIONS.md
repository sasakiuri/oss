---
description: Director の担当者登録、射座の抽選、スタートリスト配布、開始条件、25m・決勝の進行、銃器故障の記録、中断からの復旧、標的調査を説明します。
---

<!-- SPDX-License-Identifier: MIT -->

# Director 運用ガイド

[マニュアルの入口](../README.md) / Director 運用ガイド

基本操作は [Director 操作ガイド](./README.md)、接続や操作失敗への対応は [MQTT 制御・運用](./MQTT_CONTROL.md) を参照してください。
成績の確認・公表と資料の保存は [成績・データ保管ガイド](./RESULTS.md) にまとめています。

| 作業                   | 参照先                                                               |
| ---------------------- | -------------------------------------------------------------------- |
| 射座を抽選する         | [コンピューター抽選](#コンピューター抽選で射座を割り当てる)          |
| 射座割を配布する       | [スタートリストの作成と配布](#スタートリストを作成して配布する)      |
| 担当者と権限を設定する | [担当者の登録とサインイン](#担当者の登録とサインイン)                |
| 開始条件を確認する     | [開始前の運用設定](#開始前の運用設定)                                |
| 25m や決勝を進める     | [25m の標的時間制御](#25m-の標的時間制御)、[決勝の進行](#決勝の進行) |
| 銃器故障の申告を扱う   | [予選の銃器故障を記録する](#予選の銃器故障を記録する)                |
| 中断から復旧する       | [中断と安全 STOP](#中断と安全-stop)                                  |
| 標的の申告を調査する   | [調査資料を残す](#調査資料を残す)                                    |

## コンピューター抽選で射座を割り当てる

参加者を保存してから、種目の「Firing-Point Assignment」→「ISSF computer draw」を開きます。抽選対象者の「NOC」は必須です。混合団体では、同じ「Team ID」と国コードを持つ `M`・`F` 各1人の組を登録します。手動で配置する場合は [射座割の登録](./README.md#射座割を保存する) を使います。

1. グリッドの「Relays」と「Firing points」で射群数と射座数を設定する。抽選欄の「First firing point」で先頭の射座番号を指定する。
2. 「Seed」で抽選用の値を確認する。「New」で新しい値を作成できる。「MQS/RPO/OOC section」で特別区分の配置方法を選び、「Official / operator」に担当者を入力する。
3. 「Draw … relay(s) × … points」を押し、配置人数と検査結果を確認する。抽選対象からは `DNS`、`DNF`、`DSQ`、`DQB` を除外する。
4. Technical Delegate が条件を確認したら、担当者と「Audit statement」を入力し、「TD approve」で承認を記録する。
5. 「Apply approved draw」を押す。現在の射座割をすべて置き換えることを確認して適用し、「applied by …」を確認する。
6. 別のタブへ移って「Firing-Point Assignment」を開き直し、保存された選手・射群・射座を確認する。未保存のグリッド編集が残っていた場合は、その表示の「Save」で抽選結果を上書きしない。

抽選できない場合は、表示された原因に従って国コード、団体構成、射群数・射座数を見直します。「STALE」は抽選後に参加者の構成情報が変わった状態です。現在の登録情報で抽選し直してください。未適用の抽選は、担当者と理由を入力して「Void」で無効にできます。

抽選の適用後は、[スタートリストの作成・配布](#スタートリストを作成して配布する) と [Lane への選手設定](./README.md#2-lane-を競技に参加させる) へ進みます。抽選の承認・適用だけでは、この2つの操作は完了しません。

## スタートリストを作成して配布する

参加者と射座割を保存してから、種目の「Firing-Point Assignment」→「Versioned Start Lists」を開きます。

1. 「List kind」、「Discipline」、「Distribution」で一覧の区分、種目群、配布方式を選ぶ。開始予定時刻、公開期限、作成担当者を入力する。
2. 「Create snapshot version」を押し、選手名・番号・射群・射座と検査結果を確認する。
3. 「Acting role」、「Official name」、「Audit statement」を入力し、「Approve content」で内容の承認を記録する。電子配布では、追加で「TD approve paperless」による承認が必要である。
4. 「Download CSV snapshot」で保存した一覧を確認し、選択した方法で実際に配布する。
5. 配布経路を選び、「Record publication & distribution」で記録する。決勝では「Final release basis」も確認する。

版の作成・承認・CSV 保存だけでは配布済みになりません。配布操作の記録も、メールの送信や掲示を自動で行う機能ではありません。

参加者や射座割の変更で「SOURCE CHANGED」と表示された場合は、新しい版を作成して承認・配布します。再配布の記録は「Record redistribution」、配布済みの版の撤回は「Withdraw distribution」を使います。

## 担当者の登録とサインイン

画面右上の「Operator: …」から「Operator access」を開きます。初期状態の「Manual operation」ではサインインを必須にしません。担当者ごとの権限で操作を管理する場合は、競技開始前に設定します。MQTT ブローカーの認証とは別の設定です。

1. 初回は「Create the first administrator」で「Account name」と10文字以上のパスワードを入力し、「Save operator account」を押す。作成した管理者として「Signed in」が表示される。
2. 「Manage operators」の「Account to edit」で「New operator」を選ぶ。担当者の名前・パスワード・操作権限を入力し、「Save operator account」で保存する。
3. 「Require operator sign-in」を押し、「Operator sign-in is required for changes.」を確認する。
4. 担当交替時は「Sign out」し、次の担当者が「Operator name」と「Operator password」で「Sign in」する。画面上の担当者名を確認してから操作する。

- 「Administration」：大会登録、通信設定、バックアップ・復元、アカウント管理。ほかの操作権限も兼ねる。
- 「Competition operation」：Lane の参加、競技進行、中断・再開。
- 「Results and adjudication」：成績の確定・修正・公表、裁定、成績冊子。
- 「Equipment records」：標的検査、機器台帳、競技後の用具検査。

操作権限と役員の役割は別です。RTS 承認を本人のサインインで記録する担当者には、操作権限に加えて「RTS Jury (result approval)」を設定します。ほかの役割も実際の任命に合わせます。成績冊子の署名者は、別途 [大会の役員登録](./RESULTS.md#成績冊子と証拠資料を保存する) と関連付けます。

閲覧だけではサインインの有効時間は延長されず、変更操作がないまま30分経過するとサインアウトします。「Signed out · changes restricted」や権限不足のエラーが出たら、必要な権限の担当者で入り直します。閲覧と緊急の安全 STOP はサインアウト中も利用できます。

既存アカウントの変更も「Account to edit」から行います。保存すると対象者のサインインは解除されます。パスワードを変えない場合は置換用の欄を空欄にし、最後の有効な管理者は残してください。

## 開始前の運用設定

「Competition Control」 で開始前の競技を選び、「Operational profile」 を開きます。

1. 設定候補を追加するか、項目ごとに「Required」（必須）、「Advisory」（警告）、「Disabled」（無効）を選ぶ。
2. 「Scope」を確認する。「This competition」は選択中の競技、「All competitions」は Director 全体に適用される。
3. 「Current」と「Proposed」を見比べ、「Apply reviewed settings」を押す。
4. 「Settings confirmed.」を確認する。一部が失敗した場合は、各項目の現在値とエラーを確認して再適用する。

認証など二値の設定には警告モードがありません。認証設定の変更には [管理者としてのサインイン](#担当者の登録とサインイン) が必要です。競技を切り替えると、未適用の編集は破棄されます。

成績公表の追加確認は、[種目・ラウンドごとの設定](./RESULTS.md#種目ごとの公表条件を設定する) で固定できます。固定した項目には全体設定の変更が反映されないため、対象種目でも確認してください。

設定の適用とは別に、Lane の設定と実機の準備を確認してください。独立した記憶元の印刷物で成績を照合する運用では、EST の自動取得を必須にする必要はありません。Director 自体のデータ保管は [バックアップと復元](./RESULTS.md#director-のバックアップと復元) で行います。

「Saved templates」 では選択した項目のモードを再利用できます。

| 目的     | 操作                                                                                      |
| -------- | ----------------------------------------------------------------------------------------- |
| 保存する | 「Template name」 を入力し、「Save as new template」                                      |
| 読み込む | 保存済みテンプレートを選び、「Add template to proposed settings」。内容を確認して別途適用 |
| 更新する | 「Replace template with proposed settings」                                               |
| 削除する | 「Remove template」。適用済みの設定には影響しない                                         |

テンプレートは同じ Director の別競技や再起動後も使えます。射群番号、機器設定、検査結果、認証情報は含みません。
他の画面で更新された場合は 「Reload templates」 で読み直してから操作します。

測定証拠を必須にする場合は、Lane で [測定プロファイルの作成と適用](../lane/SPEC.md#測定プロファイルを作成して適用する) を行います。現在の機器構成と測定サンプルを記録し、有効期限のあるプロファイルを適用してください。最新の Lane 報告、測定根拠、期限、機器構成、適用中の時間幅が一致するまで、時刻付きの開始操作が止まります。数値だけの手入力は測定証拠になりません。時計同期、測定証拠、実機の標的信号はそれぞれ別の確認項目です。

### 開始条件の確認と再検査

「Run control」の「Pre-start checks」で、対象 Lane と試射・本射の区分を確認します。「Required」は開始を止める未完了条件、「Advisory」は警告です。

| 表示された問題           | 確認・修正する場所                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| 射群の準備・選手確認     | [射群の準備確認](#射群の準備確認を記録する) で対象の射群、段階、Lane ごとの記録を見直す           |
| EST の検査               | [標的の検査記録と Lane の対応付け](#標的の検査を記録する) を確認する                              |
| 時計差・測定値の期限     | 各 PC の時計を同期し直し、「Lanes」の「Clock」列で「Probe」または既存の測定結果を押して再検査する |
| 着弾時刻の測定証拠       | Lane の測定プロファイル、期限、現在の設備構成を確認する                                           |
| 標的の時間制御・物理信号 | 「ISSF 25m timed targets」で対象機器と信号の準備を確認する                                        |

修正後に「Refresh checks」を押します。「No outstanding configured checks.」は設定済みの検査に未完了項目がない状態です。射撃開始時にも現在の条件を再検査します。25m の標的時間制御は、プログラム開始時の検査も必要です。

独立バックアップの自動取得を開始条件にしている場合は、[自動取得の検査](#独立バックアップの自動取得を開始条件にする) も確認します。時計の検査は PC の時刻を修正する機能ではありません。許容値と有効期間は [時刻とタイマー](../lane/MQTT_DESIGN.md#時刻とタイマー) を参照してください。

### 射群の準備確認を記録する

「Competition Control」で競技を選び、「Start checks & attendance」内の「Relay readiness」を開きます。大会連携時は先に「Apply assignments」を済ませ、表示された射群番号と Lane を確認します。

1. 「Check target mode」で、これから始める「Sighting」または「Match」を選ぶ。
2. 「Relay start checks」のモードを選び、「Apply start checks to relay …」を押す。「START uses relay …」の射群とモードが意図した設定か確認する。初期値は射群1・「Advisory」である。
3. 「Official name」と「Audit statement」に担当者と実際の確認内容を入力する。各項目を現場で確認してから「Confirm」で記録する。
4. 「ready」を確認し、「Pre-start checks」の「Refresh checks」で開始条件を再検査する。

標的モードは試射・本射ごとに確認します。試射の確認だけでは本射の確認は完了しません。誤った確認や準備状態の変化は対象項目の「Revoke」で撤回し、準備を整えてから再確認します。「Confirm」が使えなければ担当者と確認内容の入力を確認してください。

標的モードの切替や試射・本射の開始には、それぞれの操作が必要です。「Required」では未完了の必須項目がある間、開始を止めます。

### 独立バックアップの自動取得を開始条件にする

先に大会の種目で [原資料の自動取得](./RESULTS.md#更新される原資料を自動取得する) を開始し、保存を確認します。「Competition Control」で競技を選び、「Start checks & attendance」内の「Backup capture start checks」を開きます。

1. 「Backup check mode」で「Required」または「Advisory」を選ぶ。初期状態は「Disabled」である。
2. 「Independent backup source」で自動取得を設定した種目を選ぶ。確認済み資料の読取時刻からの許容秒数を1〜3600秒で入力する。既定は15秒で、取得の確認間隔も考慮する。
3. 「Save backup checks」を押し、「Backup capture settings saved.」と「Saved policy」のモード、`Capture: HEALTHY` を確認する。

未保存・停止中なら自動取得を開始または再開し、読取エラーや期限切れならファイルと確認間隔を見直します。この検査は保存済み資料を最近読み取れたかの確認です。全射の記録や得点の一致は検査しません。「Required」では条件を満たすまで開始できず、「Advisory」では警告を表示します。

### 標的の検査を記録する

開始条件に EST の検査を使う場合は、大会側に検査記録を保存し、競技側で Lane と標的を対応付けます。

1. 大会の「Championship records」→「Target inspections」を開く。標的の識別名を改行またはカンマ区切りで入力する。作成者と検査方法を入力し、「Create plan」を押す。
2. 実機を検査し、検査担当者、監督する Technical Delegate、確認内容を入力する。標的ごとに「Pass」または「Fail」で結果を記録する。
3. 「Competition Control」で対象競技を選び、「EST inspection start checks」の「Inspection championship」で大会を選ぶ。各 Lane の「Targets」に使用する標的を指定し、「Save inspection start policy」で保存する。
4. 検査計画と対応付けを確認し、「Pre-start checks」の「Refresh checks」で開始条件を再検査する。

検査計画を変更した場合は「Create revised plan」で新しい版を作り、検査状態を確認します。競技側に反映されなければ「Refresh inspection」を押してください。検査の記録操作は、標的の試験や調整を自動実行しません。

## 25m の標的時間制御

25m 予選では、通常の試射終了後に「Enter timed-target match」で本射へ進みます。「ISSF 25m timed targets」で次の順に確認します。

1. 対象 Lane のステージとシリーズを揃え、「Target device」と「Physical signals」を確認する。
2. 試射シリーズが設定されている場合は「Run configured sighting series」を実行し、完了を確認する。
3. 標的の準備を確認し、「LOAD / run match series」を押す。
4. 各 Lane の ACK、プログラム、信号、完了状態、射数を確認する。
5. UNLOAD の記録が必要なシリーズでは、担当者と実際の号令時刻を入力し、「Record UNLOAD」を押す。
6. 必要な待機時間の経過後、次のシリーズへ進む。開始できない場合は Lane ごとの進行状態と未記録の UNLOAD を確認する。

画面の赤・緑はソフトウェアの状態表示です。現行構成には物理ランプ・標的回転装置への出力と自動音声の UNLOAD は含まれません。外部の標的信号装置を操作し、実際の動作を確認してください。シリーズを取り消す「Cancel」と射場の安全 STOP は別操作です。中断後の再射・補射は [25m 予選の復旧](#25m-予選の復旧) で扱います。

## 決勝の進行

大会の「Add event」で決勝用の種目を追加し、「Type」に `AR60_FINAL` などの決勝種別を選びます。その種目に決勝進出者と射座割を登録します。登録操作は [大会と射座割の準備](./README.md#1-大会と射座割を登録する) を参照してください。

「Competition Control」でも同じ決勝種別で競技を作成し、「Apply assignments」で決勝用の種目・射群を反映します。予選の種目を選んだままでは種別不一致となり、反映できません。各 Lane の選手と射座を確認してから進めます。

1. 「Final command runner」に公表済みの開始時刻と担当者を入力し、「Create command run」を押す。
2. 現在の指示、対象 Lane、必要な確認を読み、「Confirm and execute」を押す。実行結果と Lane の状態を確認する。
3. 順位判定の段階では「Final placement checkpoints」を確認する。混合団体は「Mixed Team Final checkpoints」を使う。
4. 同点処理が必要なら対象を確認し、「Start shoot-off branch」で進める。結果を確認して順位判定へ戻る。
5. 脱落対象と順位を確認し、「Record and retire rank …」を実行する。対象 Lane の完了応答を確認して次へ進む。

実行が未完了なら表示された原因を解消し、「Retry execution」または順位判定側の再試行を使います。指示の確認、Lane への操作、順位の記録は別々に残ります。進行の中止操作だけでは STOP を送りません。射撃停止が必要な場合は [安全停止の手順](#緊急の安全停止) を使います。終了後の成績確認と最終宣言は [結果の確認と公表](./RESULTS.md#結果を確認して公表する) を参照してください。

## 予選の銃器故障を記録する

「Competition Control」で大会・種目・射群を関連付けた予選を選び、「Qualification malfunction cases」を開きます。銃器故障の扱いを定義した競技で表示されます。先に「Apply assignments」で登録選手を Lane に割り当ててください。

現行画面には、終了処理が完了した競技の案件を開き直す一覧がありません。必要な記録と計算書の保存は「Finish competition」の前に行います。

1. Lane から申告を受けた場合は「Lane declarations」の「Use Lane declaration」を押す。直接受けた申告は「Athlete / firing point」で対象を選ぶ。
2. 射座、ステージ、シリーズ、記録済み射数を確認する。手入力の「Stage index」と「Series index」は0始まりである。「Record mode」で申告の「Claim」または記録のみの「Documentation only」を選び、観察した事実と担当者を入力して「Open malfunction case」を押す。
3. 対象案件の「Append an official entry」で「Entry type」を選び、役割、担当者、確認内容を入力して「Append entry」で追記する。検査は「Inspection recorded」、権限者の判定は「Classified」を使い、判定と原因を選ぶ。
4. 修理が必要なら「Repair started」と「Repair completed」で開始・終了を記録する。「Remedy authorized」で表示された措置と射数を確認して許可を記録する。実際の措置を終えた後、「Execution recorded」で実施資料の参照を残す。
5. RTS 担当者または Jury が採点を確認した後、「Score settled」で資料の参照を記録する。[計算書](#銃器故障の計算書を保存する) が必要なら、この記録の前に作成する。最後に「Completed」を追記し、履歴と状態を確認する。

台帳に記録しても Lane に射撃指示を送りません。射撃や停止は権限者の指示と対応する操作が必要です。[中断の復旧](#25m-予選の復旧) を、銃器故障の再射・補射や最低点比較の代わりに使わないでください。

記録を追記できない場合は、直前までの状態、担当者の役割、必須の資料参照を確認します。未完了の案件は予選成績の公式公表を止めます。「Completed」は台帳の処理完了であり、得点の変更や公式公表は行いません。

### 銃器故障の計算書を保存する

5発の本射を対象とする「Claim」では、実施記録後に「Malfunction score calculation」を使えます。

1. 「Original」と、表示される場合は「Recovery」に、確認した原射・復旧射の記録 ID、0〜10の整数点、結果区分、資料参照を入力する。標的別に比較する場合は、記録に基づく標的番号も指定する。
2. 担当者、役割、資料の確認内容を入力し、「Preview calculation」で採用する各射と合計を確認する。
3. 「Confirm and save calculation」で版を保存する。「Export printable calculation」で印刷用 HTML を保存し、資料と計算結果を確認する。

使わない入力枠は空欄にし、ミス、時間外、復旧時の未発射を区別します。計算書の保存・出力だけでは得点や台帳の採点確認状態は変わりません。採点への反映を確認してから、前節の「Score settled」へ進みます。

## 中断と安全 STOP

### 緊急の安全停止

「Competition Control」 の 「Range safety STOP」 は、発見済みの全 Lane が対象です。

1. 「Responsible official」と「STOP reason」を入力し、「EMERGENCY STOP」を押す。
2. Lane ごとの応答と `STOPPED` 表示を確認する。Lane はタイマーを停止し、射撃開始操作を禁止して「STOP / UNLOAD」を表示する。以後の射撃データは通常の採点から隔離される。
3. 解除時は「Explicit safety clearance」で射座ごとに銃の状態、選手の確認、前方の安全を実際に確認する。選手確認が対象外の場合は理由を記録する。
4. 解除する Lane を選び、「Clearance statement」を入力して「Clear … verified Lane(s)」を押す。解除できた Lane を確認する。

解除してもタイマーは再開せず、射撃許可にもなりません。権限者の確認後、必要な開始・再開操作を別途行います。

### 中断の記録と再開

試射・本射中の Lane を操作する場合は、「Competition Control」 内の 「Range Interruptions」 を使います。
大会の種目画面にある中断台帳では、記録の確認・追記を行えます。

1. 「Open record」で対象 Lane または射場全体、原因、開始時刻、残り時間、担当者を記録する。
2. 「Apply Lane STOP」または「Apply range STOP」を実行し、各 Lane の応答と停止時の残り時間を確認する。この記録から再開するには、中断の終了を記録する前にこの操作が必要である。
3. 中断が終わったら「End interruption」で実際の終了時刻を記録する。
4. 表示された推奨内容と [事故報告](./RESULTS.md#事故報告を記録する) を権限者が確認し、「Record official grant」で許可内容を記録する。
5. 「Apply Lane resume」または「Apply range resume」を実行する。追加試射後に本射へ戻す場合は「Resume MATCH fire」も実行する。
6. 応答と Lane の状態を確認し、復旧完了後に「Record action」から「Close record and release hold」を記録する。

台帳の作成だけでは Lane は停止しません。推奨内容は自動的に許可されず、許可の記録だけでも Lane は再開しません。
台帳への記録だけを行う場合は、再開操作を行いません。安全 STOP の記録だけでは、この中断記録から再開できません。
射場全体への操作で一部が失敗した場合、再試行は未完了の Lane が対象になります。

Lane の再起動後、一覧に「Interrupted — official resume required」がある場合も、この手順を使います。動いていた通常時計はシリーズ間も停止しています。案件を作成して「Apply Lane STOP」を行うと Lane の再起動停止を採用し、停止時の残り時間を応答します。Lane 画面に「Remaining time not verified — check the time before resuming」がある場合は、保存残り時間が未検証です。役員は Lane 画面と許可時間を確認してください。すでに PAUSED / RESUME_PENDING だった案件は同じ案件を続行します。最終シリーズ完了後のステージは新しい停止案件を追加せず、Director の満了・終了を待ちます。既存の公式停止案件は保持し、同じ案件から再開します。25m の通常の標的時間制御は絶対予定を復元します。ただし RESUME_PENDING は同じ案件の PAUSED に戻り、役員の再開指示を待ちます。PAUSED 中に実行していた予選復旧射は、復元した実行を取り消します。役員は状態と保存済みの着弾を確認して復旧手順を進めます。

再起動時の STOP は物理的な射撃インターロックではありません。独立した安全 STOP がなければ、受信した着弾は通常の規則で記録します。Lane の参加状態が解除された場合、停止済み競技のローカル再開はできません。継続できない記録は Lane の「Finish saved run」を確認して保存したまま終了します。

### 25m 予選の復旧

中断記録の 「25m series snapshot」 でステージ、シリーズ、記録済み射数を確認し、「Record official recovery decision」 で権限者の判断を記録します。
その後は許可された内容に応じて操作します。

| 許可内容               | 操作と確認                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 追加試射               | 「Start extra sighting」 で対象 Lane のみ実行                                                                                    |
| シリーズの再射・補射   | 「Start series recovery」 で実行。完了後、「Review and apply score」 で射撃データを確認し、「Apply recovery score」 で採点へ反映 |
| 記録済みシリーズの維持 | 「Review and retain recorded series」 から適用。射撃・再採点は行わない                                                           |

復旧判断の記録、射撃の実行、採点への反映は別操作です。許可された未発射分は採点適用時にミスになるため、Lane の完了状態と射撃データを必ず確認します。
必要な採点反映またはシリーズ維持の適用が成功するまで、中断記録は閉じられません。

### 調査資料を残す

標的の故障や得点への申告は「Target Examination」で扱います。競技中は「Competition Control」で対象競技を選んで操作します。過去の案件はサイドバーの「Examinations」から確認できます。

- Lane から届いた申告：「Lane EST complaint inbox」で射座、選手、発生時刻、内容を確認する。担当者を入力して「Open examination」を押すと、申告内容を保存した案件ができる。
- 直接受けた申告：「Target Examination」→「Open case」から登録する。対象 Lane、発生時刻、問題の種類、観察した事実、規則の参照、担当者を入力し、「Open case and hold data」を押す。

どちらかの方法で作成した案件を選び、「Hold active」を確認します。保全中は対象の Lane の離脱、セッションリセット、競技終了後の保持データ消去を Director が拒否します。案件の作成は、Lane の停止や資料ファイルの収集を自動では行いません。中断が必要な場合は [中断の記録と再開](#中断の記録と再開) を行います。

資料は次の順で保存し、判断を記録します。

1. 「Add evidence」で資料の種類、説明、採取時刻、採取者、参照番号または保管場所を入力し、「Append evidence」で保存する。
2. ファイルも保管する場合は、追加した資料の「Stored evidence files」を開く。担当者と入手・保管の説明を入力し、「Choose and import original file」で取り込む。保存されたファイル名を確認する。
3. 「Record action」の「Action」で「Jury / RTS decision」を選ぶ。担当者、判断内容、規則の参照を入力し、「Append action」で記録する。「Audit history」に判断が追加されたことを確認する。

ファイルは1件につき `32 MiB` まで取り込めます。「Save verified copy」で整合性を検査したコピーを保存できます。資料名や保管場所を入力するだけでは、ファイル本体は取り込まれません。

案件に「Link current event」が表示されたら、大会・種目との対応を確認し、担当者を入力して「Link scope」で関連付けます。判断を記録しても得点は変わりません。修正が必要な場合は [資料に基づく得点修正](./RESULTS.md#資料に基づいて得点を修正する) へ進みます。

資料の保管と権限者の許可を確認したら、「Record action」で「Release evidence hold」を選び、担当者と解除の根拠を記録します。「Hold released」を確認し、調査を終える場合は同じ画面から「Close case」を記録します。閉じた案件を再調査するには「Reopen case and reinstate hold」を使います。

競技の終了や Lane の離脱が引き続き拒否される場合は、エラーに示された別の保全案件と未完了の中断記録を確認してください。保全解除では Lane の再開は行いません。

## 結果を確認して公表する

競技終了後は [成績・データ保管ガイド](./RESULTS.md#結果を確認して公表する) で、成績の確定、RTS 承認、公表を進めます。[得点修正](./RESULTS.md#資料に基づいて得点を修正する) も同ガイドを参照してください。

## 独立バックアップを保存・印刷・照合する

別の記憶元から得た射撃記録との照合は [独立バックアップの操作](./RESULTS.md#独立バックアップを保存印刷照合する) を参照してください。

## 成績冊子と証拠資料を保存する

配布・保管用の出力は [成績冊子と証拠資料の保存](./RESULTS.md#成績冊子と証拠資料を保存する) を参照してください。

## Director のバックアップと復元

更新前や PC の移行には、成績資料とは別にデータベース全体のバックアップを用意します。

### バックアップを作る

[バックアップの作成手順](./RESULTS.md#バックアップを作る) を参照してください。

### バックアップから復元する

[復元手順と置き換えの注意点](./RESULTS.md#バックアップから復元する) を参照してください。

## 抗議・上訴の公式 PDF を準備する

[公式 PDF の準備手順](./RESULTS.md#抗議上訴の公式-pdf-を準備する) を参照してください。

## 大会の申告を受け付ける

受付用 Node を設置するときは、台帳の保存先にその PC のローカルディスクを指定してください。ネットワーク共有を指定して起動が止まった場合は、台帳の保存先を確認します。複数の会場で記録をやり取りするときは、各会場の Node を同期します。

Node を設置した PC で SQLite のビルドを照合するときは、台帳を指定して sqlite-build-check.mjs を実行します。「MEASURED」には、台帳を最後に書き込み用で開いた Node の実行ファイルのハッシュ、SQLite の版、ソース ID、コンパイル設定が表示されます。配布担当者から受け取った承認済み一覧と、別経路で確認した一覧のハッシュを指定すると、修正の根拠資料も照合できます。「APPROVAL_MATCHED」の結果を受入記録に保存してください。

受付用 Node の復元を練習するには、事務用配布物を展開した場所で次のコマンドを実行します。`office-practice` には、使用する PC 上の新しいフォルダー名を指定してください。

```sh
node packages/saika-node/src/recovery-drill.mjs office-practice
```

演習では架空の原票を2件保存し、1件目を保存した直後にバックアップを作成します。復元後の出力で、状態が `RECOVERY_HOLD`、`recoveredOriginals` が `PAPER-001`、`outsideBackup` が `PAPER-002` であることを確認してください。2件目の原票はバックアップの作成後に届いたため、復元の対象外です。

受付用 Node のバックアップを作成したら、管理者は出力の `file.sha256` を大会名、会場、作成日時とともに別の保管先に控えます。検証時と復元時は archive.mjs の `--sha256` にその値を指定してください。送信側と受信側がともに古い状態に戻っても、それぞれの控えがあれば、どちらが復元対象と異なるかを確認できます。

受付の担当者は、案件の受付控えを `GET /api/v3/resources/cases/{id}?revision=1` で取得し、JSON ファイルを別の保管先に保存してください。案件に追記した後も、受付時の控えを取得できます。管理者はバックアップの検証時と復元時に、控えごとに `--receipt ファイル名` を指定します。控えと一致する受付番号は `verifiedReceipts` に表示されます。控えにある受付が見つからない場合や内容が異なる場合、復元処理は保存先を作る前に止まります。受付後の追記や裁定は別に照合してください。

裁定を発行したら、閲覧権限のある役員は裁定ごとの JSON 応答を別の保管先に保存してください。管理者はバックアップの検証時と復元時に、裁定ごとに `--decision ファイル名` を指定します。控えにある裁定が見つからない場合や内容が異なる場合、復元処理は保存先を作る前に止まります。復元後は、照合した裁定の ID を復元記録の `verifiedDecisions` で確認できます。

復元した案件を照会する管理者は、検証用の Node に新しいプロファイル ID と TLS 鍵を設定し、照会を担当する端末を登録してください。通常運用で使ったプロファイル ID や鍵を指定すると、検証用の Node は起動を中止します。古い台帳にこの履歴がない場合は、別に保管した通常運用のプロファイル ID と TLS 公開鍵のハッシュを `recoverySourceIdentity` に指定します。元の情報が分からない場合も、archive.mjs の `verify` でバックアップを検査できます。

Director の「Championships」から「Receipt desk」を開きます。接続先の大会と受付担当者を確認してから、申告者、代理関係、言語、受付方法、申告内容を入力してください。紙や口頭で受けた申告では、現場で受け取った時刻を記録します。

受付と追記の詳細には、入力に使ったアカウントを表示します。受付担当者の個人 ID は、権限を登録するときに本人との対応を確認した場合に表示します。過去の記録や個人 ID を登録していないアカウントでは「Not recorded」と表示します。

保存すると Node が受付番号を発行します。受付担当者は自分の受付一覧から番号と申告内容を確認できます。受付直後の状態は「OPEN」、受理の判断は「UNDECIDED」です。接続できないときは大会の受付窓口で申告を受け、接続の回復後に元の受付情報を登録してください。

「My receipts」に表示されるのは、自分が電子台帳に入力した申告です。一覧を取得できなかった場合は「Refresh list」で再取得します。受付を締め切る前に、他の窓口で受領した申告と、電子台帳に未入力の紙の受付票も確認してください。

受付端末が使えないときに備え、事務用配布物の `packages/saika-node/deploy/paper-intake.html` をブラウザーで開いて印刷し、窓口の連絡先を記入しておきます。紙で申告を受けたら、受付番号、申告と受領の日時、時刻の根拠、原資料の保管先を記録してください。後日 Director に入力した担当者は、電子台帳の受付番号を用紙に追記します。

紙や口頭の申告を後日入力する場合は、「Time sources and uncertainty」で申告、受領、事象の各時刻について根拠を記録してください。元の記録日時、時刻の不確かさ（ミリ秒）、根拠資料を個別に入力できます。時刻やその精度が分からなければ空欄にします。当事者の追記では「Submission time evidence」を使います。担当役員は受付詳細の「Time evidence」と「Entered at」で元の記録と入力日時を照合し、大会の手続に従って期限を判断してください。

受付画面に「STORAGE_FAULT」と表示されたら、申告の原本を手元に残し、Node の管理者に保存先の空き容量と書き込み権限を確認してもらいます。復旧後は受付画面の「Look up this filing」で同じ案件の受付番号を確認してください。受付記録が見つからない場合は「Retry receipt」で元の申告を再送します。

当事者の説明、回答、取下げの申出を追記するには、対象の受付を開き、「Case history」で種類と内容を登録します。案件の履歴には各版の内容が残ります。別の端末から先に追記されたときは、最新の履歴を確認してから再送してください。取下げの申出も履歴に残ります。受理、裁定、終結は大会が定めた手順で行ってください。

翻訳を訂正するときは「TRANSLATION」を選び、原文のハッシュ、言語、翻訳者、版、確認状態を指定して訂正文を追記します。原文が同じ案件の提出記録なら、「Case history」の「Record digest」を使えます。翻訳は原文が届く前にも登録できます。審理で使う資料の確定には原文が必要です。担当役員は「Manage assigned cases」で案件を開き、「Corrected translation」に表示された記録番号を受付担当者に伝えてください。原文と各版を照合し、訂正が裁定理由、相手に伝わった内容、期限に影響するかを大会の手続に従って判断します。

口頭の判断について証言が食い違う場合は、「Case history」で「External decision evidence · Unverified」と表示された各記録を確認します。申告された判断者と時刻、原資料のハッシュ、証言を入力した担当者をそれぞれ確認してください。どの証言を採用するかは、権限のある担当者が原資料に照らして判断します。

上訴は「Case route」で「APPEAL」を選びます。対象の裁定 ID が分かる場合は「Decision ID (if known)」に入力してください。通常の上訴が認められない案件でも、申出を記録できます。受付後も元の裁定は効力を保ち、上訴の受理と執行停止はそれぞれ権限者が判断します。

紙資料を電子化したファイルは、管理者が Node の `receipt-evidence.mjs submit` を使って既存の案件に添付できます。口頭の判断を報告する証言書には `RecordExternalDecisionEvidence` を使い、証言ごとに原資料、申告された判断者と時刻、証言の要旨を登録してください。後日持ち込まれたファイルと原本を照合するには、同じ案件 ID と追記 ID を指定して `compare` を実行します。

管理者は Director のユーザーデータフォルダーに `receipt-desk.json` を置きます。`origin` に Node の HTTPS 接続先、`workspaceId`、`meetId`、`principalId` に接続先と担当者の ID を指定します。`caFile`、`certificateFile`、`keyFile`、`bearerTokenFile` はそれぞれ認証局証明書、クライアント証明書、秘密鍵、トークンを保存したファイルのパスです。相対パスは設定ファイルの場所を基準にします。

## 案件を関連付けて外部機関に引き継ぐ

外部機関に案件を引き継ぐ役員は「Ballot desk」に接続し、「Manage assigned cases」から担当案件を開きます。同じ事象への申告をまとめて確認するには「Link cases」で案件を関連付けてください。各申告の受付番号、当事者、受付時刻は個別に残ります。

申告を審理に回すには、「Manage assigned cases」で受付の種類と申告内容を確認し、「Route case for hearing」を選びます。「Adopted case procedure」には、その案件を担当できる役職と規則の ID が表示されます。受理を保留するときは「Leave undecided」のまま理由を入力し、「Review operation」で内容を確かめて「Confirm operation」を押してください。後から受理を決めるときは、案件を開き直し、「Review admissibility」で「Admit for hearing」を選びます。大会の規則が変わった場合は、最新の担当機関と規則を確認してから確定してください。

上訴の担当者は「Manage assigned cases」で上訴案件を開き、元の裁定の版、通常上訴に関する条項、受理の可否を判断する機関を確認します。元の裁定がある案件の閲覧権限も必要です。「Route appeal for admissibility review」で理由を入力し、「Review operation」「Confirm operation」の順に押してください。振り分けた後も、受理の可否は未決です。

「Appeal procedure」の「Eligible claimants」で、元の裁定に適用された規則が誰に上訴を認めているか確認します。代理人による申告では、「Claimed relationship」に記録された本人との関係を委任状などの資料と照合してから、受理の可否を判断してください。

通常上訴を認めない条項に基づいて受理不能とする提案は、「Ballot desk」で確認できます。委員は元の裁定 ID、認定した事実、理由、根拠条項を読んでから投票します。裁定の発行後、担当者が上訴案件に結果を適用すると、受理状態が「INADMISSIBLE」に変わります。申立人への送達は別に記録してください。上訴の受付番号と元の裁定は保持されます。

元の裁定に適用された規則が誤記更正の担当機関を指定している場合、「Appeal procedure」にその役職、権限を定めた規則の ID と版が表示されます。通常上訴の受理を判断する機関は「Admissibility authority policy」で確認してください。受理不能の裁定には、元の裁定 ID、根拠条項、誤記更正の窓口の有無が記録されます。申立人に送達する際は、この内容を伝えてください。

裁定で議事録の追補などを手作業で行う場合、審議画面の「Manual outcome」に作業内容と根拠資料が表示されます。発行後は「Manage assigned cases」で案件を開くと「Manual reconciliation required」と表示されます。担当者は原資料と実際の結果を照合し、結果ごとに確認内容と証拠を Node に登録してください。すべての照合記録を確認すると、案件の「Decision effects」が「applied」に変わります。裁定の送達は別途記録してください。

照合と送達が済んだ案件は「Manage assigned cases」で開き、「Close resolved case」を選びます。終結理由を入力して「Review operation」を押し、裁定と送達記録を確かめてから「Confirm operation」を押してください。未処理の上訴や期限の確認が残っている場合、または照合後に資料が追加された場合は終結できません。終結した案件には、担当者、理由、照合と送達の記録が残ります。

大会が外部機関への紹介を役員個人の判断に委ねている場合は、任命された本人が「Ballot desk」の「Review individual decisions」を開きます。「Review proposal」で提案を選び、事実、理由、紹介先、適用条項と証拠を確認してください。大会が協議を求めている場合は、回答がそろってから裁定を発行できます。

「Deciding appointment」で今回の任命を選び、「Issue individual decision」を押します。紹介先を確認して「Confirm individual decision」を押すと、裁定 ID が表示されます。確認中に任命や案件が変わったときは、提案を開き直してください。書面で異議が届いたら別の案件として登録し、元の案件に関連付けます。合議で審理する場合は、新しい提案について委員が投票します。

専門機関に判断を委ねる案件では、「Select referral procedure」で大会が採用した手続を選び、「Record external referral」で紹介先と理由を記録します。紹介状や資料は大会が指定した方法で届けてください。引継ぎ後は「Close with handover」で引き受けた人の ID、次の作業、受領と通知の証拠を記録します。未了事項があれば「Closed with outstanding work」を選び、残っている作業を1行に1件ずつ入力してください。「Review operation」で内容を確認し、「Confirm operation」で確定します。

## 外部機関への紹介について投票する

大会で採用した規則と役員の任命を、あらかじめ Node に登録します。権限を持つ役員が資料と提案の版を固定し、審議を開きます。管理者は Director のユーザーデータフォルダーに、投票用の `ballot-desk.json` を置きます。接続先と証明書ファイルの指定方法は受付用と同じです。案件を担当する `procedure-official` の証明書とトークンを指定します。`principalId` には Director のアカウント ID を、`personId` には任命された本人の ID を設定してください。

投票する役員は「Championships」から「Ballot desk」を開き、「Connect to ballot desk」で接続します。大会と本人の ID を確かめ、一覧から案件の審議を選んでください。提案の理由、適用条項、紹介先、審理に使う資料を確認し、賛否を選んで「Cast ballot」を押します。大会の規則が棄権を認める場合は「Abstain」も選べます。締切前の差替えが認められている場合は、自分の現在の票を確認し、新しい選択肢を選んで「Replace ballot」を押してください。

「Attendance on panel revision」には、現在の委員構成の版、出席記録の人数、自分の出席状況が表示されます。回避の記録がある場合は、その旨も表示されます。委員交代後は審議の版と委員構成の版を照合し、引き継いだ委員の出席を議事録などで確認してください。

締切の権限がある役員は「Close voting」を押し、表示された投票の版を確認します。未投票のまま締め切る理由を求められた場合は、その理由を入力し、「Confirm close voting」で確定します。「Closed ballot cut」に確定した票集合の ID が表示されます。裁定の発行にはこの ID とダイジェストを使います。接続が途切れたときは、再接続して記録を確かめてください。
