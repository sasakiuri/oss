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

認証を有効にした Director で変更操作の履歴を調べるには、管理者が「Operator access」の「Recent operator activity」を開きます。操作名と時刻、担当者、結果を確認してください。診断ログには失敗した操作名や入力検査のエラー件数が残ります。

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

外部の npm パッケージを事務用 Node の入力処理に追加する依頼は、受付案件として記録します。パッケージと説明書を原資料として添付し、希望する用途、審査が必要な理由、依頼を引き継ぐ窓口を記入してください。設定ファイルの `plugins` に追加パッケージを指定すると、台帳を開く前に起動が止まります。受付を再開するときは、確認済みの配布物と設定を使います。

受付台帳の同期先を登録する前に、両会場の管理者がワークスペース ID と大会 ID を照合します。相手から確認した値を同期設定の `peers` に `workspaceId` と `meetId` として記入してください。どちらかが自会場の設定と異なると、受付用 Node は起動時に該当する同期設定を拒否します。

受付台帳の同期にポート 443 を使う会場では、管理者と接続を確認した WSS の URL を受付用 Node の `broker` に設定してください。接続試験には、本番で使うホスト名、パス、認証局、クライアント証明書を使います。

受付台帳の同期中に接続が切れても、受付担当者はその会場で申告を保存できます。復旧後は、相手の会場がどこまで保存したかを受付用 Node の `venue:status` で確認してください。

会場間で大量の受付記録を送る場合は、両会場の Node が一括送信に対応していることを確認し、双方の同期先設定に `batchCaseRegister: true` を指定してください。受信側は1件ずつ署名を照合し、まとめて保存してから受領を返します。途中で接続が切れた場合は、相手が保存を確認した位置から再送します。

通信が途切れても、会場では届出の受付を続けられます。各端末は最初に 1 秒から 2 秒待って再接続を試みます。失敗が続くと待ち時間は最大 30 秒まで延びます。複数の会場から接続が集中しないよう、端末ごとに待ち時間が異なります。

受付用 Node の端末で `venue:status` に `--summary` を付けると、同じ接続障害を 1 件にまとめて表示します。会場の記録管理者は、優先度、同期先ごとの未受領件数、次に行う操作を確認してください。再接続後は、接続時点までの記録を相手が受領すると表示が消えます。件数が `unknown` の場合は台帳の連番と受領位置を照合してください。

受付用 Node の `venue:status --summary` に同期用 ID の重複が表示された場合、該当端末は再起動後も同期を保留します。その間も申告を端末に保存できます。会場の記録管理者は両端末を同期回線から切り離し、双方の受付原本を照合してください。重複した接続資格を失効させ、正本を保管する端末を新しい世代と署名鍵で登録します。各同期先でも新しい登録内容を確認してください。

記録が多数たまった場合、送信側は相手が 64 件分を保存したことを確認すると、続きの送信手続を始めます。

受付用 Node を正常終了すると、`lastShutdown` に終了時刻と台帳の保存位置が残ります。`--summary` では、終了時に各会場が受領していた番号と未受領件数を確認できます。再起動後もこの値は終了時点を示します。異常終了後は記録の時刻を確認してください。

受付用 Node の `venue:status` で `streams` を確認します。`persistedThrough` は先頭から連続して保存した番号です。`highestStoredSeq` は台帳に残る最大の番号です。値が異なる場合は、独立して保管したバックアップで欠けた範囲を照合してください。`holds` に `UNRECOVERABLE_RANGE` があると、その相手への送信は保留されます。相手が受領した位置は `receipts` で確認できます。

受信側で過去に受領した記録が欠け、その番号を飛ばして同期を再開しようとすると、`holds` に `STORE_REGRESSION` が記録されます。送信側の `receipts` と受信側の `persistedThrough` を照合してください。

Node を設置した PC で SQLite のビルドを照合するときは、台帳を指定して sqlite-build-check.mjs を実行します。「MEASURED」には、台帳を最後に書き込み用で開いた Node の実行ファイルのハッシュ、SQLite の版、ソース ID、コンパイル設定が表示されます。配布担当者から受け取った承認済み一覧と、別経路で確認した一覧のハッシュを指定すると、修正の根拠資料も照合できます。「APPROVAL_MATCHED」の結果を受入記録に保存してください。

受付用 Node は Director とは別のプロセスで台帳を保存します。複数の窓口で同じ台帳を使うときは、各端末を同じ Node に接続し、担当者ごとに登録した証明書とアカウントを使ってください。受付一覧では、ログイン中のアカウントで登録した原票を確認できます。

担当者の登録中に事務端末が停止した場合は、管理者が配布物の展開先で次のコマンドを実行します。`issue.json` には、最初の発行に使った申請ファイルを指定してください。

```sh
node packages/saika-node/src/enrollment.mjs status --config node.json --request issue.json
```

`NOT_ISSUED` なら、同じ登録 ID で発行をやり直します。最初のトークンファイルが残っている場合は、新しいファイル名を指定してください。`ACTIVE` は有効、`SCHEDULED` は有効期間の開始前です。表示されたアカウントと権限を確かめ、元のトークンファイルを指定して発行コマンドを再実行すると、保存した登録内容と照合できます。`REVOKED` は失効済み、`EXPIRED` は期限切れです。引き続きアクセスが必要な場合は、新たな承認を受けて登録します。

受付開始前に、管理者は受付用 Node の時計を大会の基準時刻と照合してください。Node で以下のコマンドを実行し、`--planned-end` に大会の終了予定時刻を UTC で指定します。`requiredUntil` は終了予定の24時間後です。`coversWindow` が `false` の場合は、`issues` で示された権限、端末証明書、サーバー証明書の登録内容と有効期間を確認してください。

```sh
node packages/saika-node/src/enrollment.mjs check-window --config node.json --request issue.json --certificate client.pem --planned-end "$PLANNED_END_UTC"
```

受付画面と審理画面には、接続期限の5分前から期限の時刻が表示されます。入力途中の申告や投票があれば、担当者は送信状況を確認してください。期限を過ぎた場合はサインインして再接続し、受付控えや投票の記録を照合してください。

オフラインの受付用 Node は会場に保存した登録情報で権限を確認します。別の窓口から権限取り消しの連絡を受けた管理者は、対象の登録 ID を照合し、会場の Node で権限を取り消してください。会場で取り消すか有効期限を迎えるまで、担当者は元の権限を使えます。再登録した担当者は受付控えを照合し、中断中に送信期限が切れた申告を出し直す前に、原本と受付状況を確認してください。

Director を閉じても、稼働中の Node は他の窓口からの受付を続けます。端末のターミナルから Node を起動した場合は、受付中はターミナルとログインセッションを維持してください。Linux でログアウト後も受付を続ける会場では、管理者が配布用の systemd ユニットを使って Node を起動します。

事務用 Node をオフラインで更新するときは、現在の設定に登録した署名用証明書と、リリースの承認記録にある SHA-256 を使います。保守用 PC の時計を確認し、導入済みの検証ツールに配布物と署名ファイルを渡してください。

```sh
node packages/saika-node/src/office-update.mjs --config /office/node.json --archive office.tgz --signature office.sig --sha256 APPROVED_SHA256 --output /office/staging/update-01
```

`SIGNATURE_VERIFIED` が表示されたら、出力先の `update/office.tgz` を導入試験に使います。結果にある配布物と証明書のハッシュを承認記録と一緒に保管してください。署名者が未登録の場合、証明書が有効期間外の場合、署名や配布物のハッシュが合わない場合は更新を保留します。現在の受付を続け、保管担当者が別の経路で署名者と承認内容を確認してください。

旧版の保守を終了して記録の再現用に残すときは、保管担当者が元のサービスを止めます。検証済みのバックアップ、当時の配布物と実行環境を保存し、保守中の事務用 Node の配布物から次のコマンドを実行してください。元の設定ファイルと保守終了の理由を指定します。

```sh
node packages/saika-node/src/retire-writer.mjs --config /office/old-active.json --reason "保守終了の決定 R-10"
```

出力された記録には大会 ID、旧サービスのプロファイル ID、理由、退役日時が載ります。元の台帳と隣の `.writer-lock.sqlite` ファイルを一緒に保管してください。旧サービスはこのロックを確認して書き込みを停止します。ロックに対応する前の版は、書き込み可能な運用環境から切り離して保管してください。記録を読み返すときは、閲覧用に別の証明書とプロファイルを用意し、`REPLAY` で起動します。別の PC へ移すときは、検証済みのバックアップを `archive.mjs restore` で復元してください。

受付用 Node をアンインストールするときは、サービスを停止し、台帳のバックアップを作成してください。保管担当者は、別に保管した SHA-256 と受付控えでバックアップを検証し、大会 ID、作業領域 ID、台帳・証拠資料・紙の原本の保管先を照合します。原本を引き受けた担当者の氏名と受領日時も記録してください。接続設定、権限の登録ファイル、TLS 鍵は台帳のバックアップに含まれないため、鍵の管理者と保管先を確認してください。

削除するのは配布物を展開したプログラムのフォルダーです。その中に大会のファイルがある場合は、保管担当者が識別して保全を確認するまでフォルダーごと残してください。機材の譲渡や原本の廃棄は、各管理者が別に判断します。

受付用 Node の復元を練習するには、事務用配布物を展開した場所で次のコマンドを実行します。`office-practice` には、使用する PC 上の新しいフォルダー名を指定してください。

```sh
node packages/saika-node/src/recovery-drill.mjs office-practice
```

演習では架空の原票を2件保存し、1件目を保存した直後にバックアップを作成します。復元後の出力で、状態が `RECOVERY_HOLD`、`recoveredOriginals` が `PAPER-001`、`outsideBackup` が `PAPER-002` であることを確認してください。2件目の原票はバックアップの作成後に届いたため、復元の対象外です。

受付用 Node の設定ファイルを失い、元の台帳が残っている場合は、事務用配布物の `archive.mjs create` で元の台帳からバックアップを作成します。`verify` に `--receipt` で別に保管した受付控えを指定してください。出力の `metadata.workspaceId` と `metadata.meetId` を設定ファイルの控えと照合し、元の台帳のパスを確認してから設定を戻し、受付用 Node を起動します。

受付用 Node のバックアップを作成したら、管理者は出力の `file.sha256` を大会名、会場、作成日時とともに別の保管先に控えます。検証時と復元時は archive.mjs の `--sha256` にその値を指定してください。送信側と受信側がともに古い状態に戻っても、それぞれの控えがあれば、どちらが復元対象と異なるかを確認できます。

受付を締めたら、記録の保管担当者が `office-closeout.mjs sign` でバックアップの集計表に署名します。集計表には解決済みの案件、確認を要する案件、会場別の未送信件数、未完の資料提出、保全指示の件数が載ります。引継ぎ先は、別に保管したバックアップの SHA-256 と保管担当者の公開鍵を使い、`office-closeout.mjs verify` で集計表と署名を照合してください。送信先や未送信件数が不明な場合は、会場の台帳を確認します。現場の資源を返却した記録は、現場担当者から別に受け取ってください。

個人予選の速報や最終順位表を長期保管する場合は、バックアップのほかに、照合に使った事務用配布物と対応する Node.js を保管します。配布物には記録を読むための定義ファイルと帳票を作るプログラムが含まれます。配布物と Node.js の SHA-256、公表 ID、公表時に書き出した HTML ファイルの SHA-256 を別の保管先に控えてください。

初回と定期点検に加え、保管媒体を替えた際にも、配布物と Node.js を控えの SHA-256 で確認してから、オフラインの端末で次のコマンドを実行します。

```sh
node packages/saika-node/src/archive.mjs verify ARCHIVE --sha256 LEDGER_SHA256 --publication PUBLICATION_ID --document-sha256 HTML_SHA256
```

このコマンドは台帳を読み取り専用で開き、公表時の規則と会場提出版から帳票を再生成します。保管した帳票と再生成した帳票が公表時の SHA-256 に一致したら、確認日と出力を保管してください。`verifiedPublication.rules` に規則文書の版と参照箇所が載ります。署名付きの会場提出版では、台帳内の公開鍵で署名を照合します。`sources` の `signingKeySha256` が `null` の提出版には署名がありません。

公表済みの個人予選で、同点を扱う規則を変えた場合の順位を調べるには、試算用の `QualificationRankingPolicy` を JSON ファイルに保存します。`scopeId` には公表版と同じ対象を、`ruleRef` には試算に使う規則の版と条項を指定してください。同点をすべて同順位とする場合は、`tieBreaks` を空の配列、`seriesCount` を `null`、`completeTie` を `SHARED_RANK` にします。

公表当時の配布物で帳票を照合した後、試算に使う配布物で次のコマンドを実行します。

```sh
node packages/saika-node/src/archive.mjs compare-rules ARCHIVE --publication PUBLICATION_ID --policy trial.json --sha256 LEDGER_SHA256 --document-sha256 HTML_SHA256
```

`changes` には順位が変わる選手のエントリー ID、成績版、公表順位と試算順位が並びます。試算には指定した公表版の成績を使います。同点の解消に役員の判断や追加資料が要る場合は `UNRESOLVED` と理由が表示されます。試算結果は台帳とは別に保管してください。

提出済みの選考名簿を照合するには、正式成績の `publicationId`、`scopeId`、`documentDigest` を JSON に保存します。名簿に記載された出場 ID を配列 `entryIds` に入れてください。

`archive.mjs check-selection ARCHIVE FILED_LIST.json --sha256 LEDGER_SHA256` を実行してください。最終枠で同順位の選手が並んだ場合、順位の付いた選手が定員に足りない場合、または公表時の規則に定員の定めがない場合は、`OFFICIAL_REVIEW_REQUIRED` と理由が表示されます。担当役員は提出済み名簿、正式成績、採用条項を照合してください。

次ラウンドの初期得点も照合する場合は、提出済み名簿にラウンド ID と各選手の初期得点を含めます。対象ラウンドの採用条項に従い、ゼロから始めるか、予選の正式得点を引き継ぐかを照合します。結果には参照した成績の版と照合先の得点が載ります。条項が登録されていないラウンドは担当役員が確認してください。

受付用 Node は既存の台帳で受付を再開する前に、書き込み済みの変更を含めて SQLite の整合性と外部キーを検査します。検査に失敗したら、管理者は元の台帳と同じ場所にあるジャーナルを一緒に保全してください。別に控えたハッシュと受付控えでバックアップを照合し、新しいフォルダーに復元して `RECOVERY` モードで記録を確認します。

元台帳とバックアップの保管先を調べるには、archive.mjs の `verify` に `--compare-storage-with 元台帳のパス` を追加してください。`storageComparison.filesystem` が「SAME」なら同じファイルシステム上にあります。「DIFFERENT」でも、1台のディスクを分割している場合があります。独立した保管先として数える前に、実際の媒体と、一方の故障が他方に及ぶ範囲を確認してください。

バックアップの作成時と復元時に、Node は保全指定と保存対象の資料番号を照合します。転送途中の資料は、受信済みと記録した位置までデータが連続しているかを検査します。保全対象や受信済みの部分に欠落があると処理が止まります。

受付の担当者は「Receipt desk」で案件を開き、「Download original receipt」を押して JSON 形式の受付控えを別の保管先に保存してください。案件に追記した後も、受付時の控えを取得できます。管理者はバックアップの検証時と復元時に、控えごとに `--receipt ファイル名` を指定します。控えと一致する受付番号は `verifiedReceipts` に表示されます。控えにある受付が見つからない場合や内容が異なる場合、復元処理は保存先を作る前に止まります。受付後の追記や裁定は別に照合してください。

元の台帳が使えず、復元に使うバックアップを選ぶ場合は、事務用 Node の `archive.mjs compare-records` で候補ごとに照合します。バックアップ作成時に控えたハッシュと、別に保管した受付控えや裁定書を指定してください。結果には控えごとの受付番号または裁定 ID と版が載ります。`MATCH` は一致、`MISSING` はその候補に記録がないこと、`DIFFERENT` は内容の違いを示します。照合結果と控えを保管し、控えを用意できなかった記録は未確認として引き継いでください。

会場の台帳とバックアップを失い、本部に公表時の HTML が残っている場合は、次のコマンドで帳票に印刷された版と公表予定 ID を確認できます。HTML の SHA-256 を別に保管していれば `--document-sha256` で指定します。紙の写しや回収した原本は、ファイルごとに `--paper` で指定してください。

```sh
node packages/saika-node/src/archive.mjs inspect-result issued.html --paper venue-original.json --paper independent-scan.pdf
```

個人予選の順位表では、各行の順位、合計、会場提出 ID、成績版 ID と原資料の SHA-256 を確認できます。`missingSourceDigests` には、順位表が参照する原資料のうち、渡したファイルで照合できなかったものが残ります。会場提出成績の参考帳票では、原資料の一覧は確認できません。紙をスキャンした場合は、写しに記載された値と順位表を目視で照合し、差異を記録してください。

照合結果は部分的な証拠として扱います。公表の効力、元の取得履歴、過去の裁定は未確認です。補足の判断が必要な場合は、新しい案件に残存帳票、紙の写し、照合結果を添付し、権限のある担当者が確認できた事実と不足資料を裁定に記録します。元の版と新しい受付番号・裁定 ID を別々に保管してください。

事務用 Node の台帳を失い、会場に成績の提出用 JSON が残っている場合は、次のコマンドで提出内容と原票の写しを照合できます。

```sh
node packages/saika-node/src/archive.mjs inspect-return venue-sheet.json --paper venue-original.json
```

提出ファイルのハッシュを別に保管している場合は `--document-sha256` で指定してください。`missingSourceDigests` には写しが見つからない原票のハッシュが表示されます。`entriesWithoutSourceDigest` には、原票のハッシュが記載されていない参加記録の ID が表示されます。大会事務局での受領、公表、裁定とその履行は、それぞれの控えで確認してください。

2つのバックアップに同じ案件があるときは、事務用 Node の `archive.mjs compare-case` に両方の保存先と案件 ID を指定します。`--sha256` に1つ目、`--other-sha256` に2つ目のバックアップのハッシュを入力してください。`commonThrough` は両方で一致した最後の案件版、`firstDifference` は最初に内容が分かれた版を示します。

`DIVERGED` が出たら両方のバックアップを保管し、それぞれの書き込み元と世代、食い違う記録を照合します。復元先を分けて受付控えや裁定書と突き合わせ、どの記録を採用するかは担当役員に引き継いでください。

受付記録の送信元を古いバックアップから復元したら、受信側にもバックアップを作ります。事務用 Node で次のコマンドを実行してください。送信元の ID と当時の保存世代を指定し、それぞれのバックアップを作ったときに控えたハッシュを入力します。

```sh
node packages/saika-node/src/archive.mjs compare-origin /archives/sender /archives/receiver --origin NODE_ID --epoch STORE_EPOCH --sha256 SENDER_DIGEST --other-sha256 RECEIVER_DIGEST
```

受領した各記録の署名を確かめるには、送信元の管理者と別経路で照合した公開鍵を `--origin-key FILE.pem` で指定してください。`receiver.verifiedReceivedMarkers` は署名と台帳の内容が一致した件数です。欠落の有無は送受信側の連番で確認します。仲介サーバーは署名済み記録の配送を遅らせたり止めたりできるため、配送の確認には送信側の控えも使ってください。

`commonThrough` は双方で連続して一致した最後の番号です。`RECEIVER_HAS_LATER_MARKERS` が出たら、`remaining` に示された番号の範囲は受信側だけに残っています。受信側に残るのは案件の版を特定する記録です。申告本文は受付控えや原本と照合してください。欠番や内容の食い違いが出た場合も、双方のバックアップを保管します。

復元した台帳は照会用に保管します。受付を再開するときは、新しいデータベース、送信元 ID、保存世代、鍵を用意して受信側に登録してください。受信側では従来の台帳を使い続けると、旧送信元の記録も後から照合できます。

裁定を発行したら、閲覧権限のある役員は裁定ごとの JSON 応答を別の保管先に保存してください。管理者はバックアップの検証時と復元時に、裁定ごとに `--decision ファイル名` を指定します。控えにある裁定が見つからない場合や内容が異なる場合、復元処理は保存先を作る前に止まります。復元後は、照合した裁定の ID を復元記録の `verifiedDecisions` で確認できます。

裁定の一部を公開するには、大会で採用した公開条項を `publicExtractRule` に登録します。起案者は裁定案にその条項を記載し、`publicExtract` に公表用の整理番号、結論、理由、不服申立ての案内を入力してください。氏名、医療情報、証言などは非公開の記録に残します。役員は「Ballot desk」の「Wording for public release」で全文を読み、採決または発行に進みます。

記録担当者は公表の直前にバックアップを作成し、`archive.mjs public-ruling ARCHIVE DECISION_ID --sha256 LEDGER_SHA256` を実行します。出力にはバックアップの作成時刻、承認した公開文面、採用条項、通常の不服申立てに関する規定が載ります。個々の受取人への送達と申立期限は案件の記録で確認してください。再審査中、失効、または効力停止中の裁定は書き出せません。

復元した案件を照会する管理者は、検証用の Node に新しいプロファイル ID と TLS 鍵を設定し、照会を担当する端末を登録してください。通常運用で使ったプロファイル ID や鍵を指定すると、検証用の Node は起動を中止します。古い台帳にこの履歴がない場合は、別に保管した通常運用のプロファイル ID と TLS 公開鍵のハッシュを `recoverySourceIdentity` に指定します。元の情報が分からない場合も、archive.mjs の `verify` でバックアップを検査できます。

Director の「Championships」から「Receipt desk」を開きます。接続先の大会と受付担当者を確認してから、申告者、代理関係、言語、受付方法、申告内容を入力してください。紙や口頭で受けた申告では、現場で受け取った時刻を記録します。

「Case route」では紙の受付票に記録した申告の種類を選びます。

| 紙の申告の種類       | Case route                                 |
| -------------------- | ------------------------------------------ |
| 得点への抗議         | Score protest                              |
| 表示への申告         | Electronic target display complaint        |
| 決勝での表示への申告 | Finals electronic target display complaint |
| 用具検査の所見       | Equipment inspection finding               |

分類が分からないときは「Other or not yet classified」を選び、申告者の言葉をそのまま記録してください。

別会場の記録を入力するときは、「Source time zone」に原本の時間帯を指定します。初期値は受付端末の時間帯です。夏時間の終了で同じ現地時刻が二度現れる場合は、該当する時刻欄で原本の UTC オフセットを選んでください。夏時間の開始で存在しない現地時刻を入力すると、時刻の確認を求められます。受付控えと案件履歴には原本から入力した現地時刻、時間帯、オフセットが UTC 時刻とともに表示されます。受領時刻だけが分かる申告は、発生時刻と申告時刻を空欄にして、受領時刻とその根拠を記録してください。

受付と追記の詳細には、入力に使ったアカウントを表示します。受付担当者の個人 ID は、権限を登録するときに本人との対応を確認した場合に表示します。過去の記録や個人 ID を登録していないアカウントでは「Not recorded」と表示します。

保存すると Node が受付番号を発行します。受付担当者は自分の受付一覧から番号と申告内容を確認できます。受付直後の状態は「OPEN」、受理の判断は「UNDECIDED」です。接続できないときは大会の受付窓口で申告を受け、接続の回復後に元の受付情報を登録してください。

決済端末が故障しても申告を保存し、申立人に受付番号を伝えてください。抗議料の納付義務や支払いの有無は、申告を保存した後で確認できます。受理の可否は担当役員が大会の規則に従って判断します。

会計担当者は事務用 Node の `RecordFeeMovement` で、納付義務、収納、返金、没収、免除を案件ごとに分けて記録してください。金額と通貨を原資料で確認し、各記録にその資料を添付します。金額を個別に決めた場合は、その決定を確認した記録も必要です。免除には、大会が採用した免除条項と、対象案件の免除を権限者が認めた記録を添えます。

同じ案件と通貨に複数の料金規程が適用されると、事務用 Node は会計担当者に `FEE_POLICY_CONFLICT` と料金規程の ID を返します。案件の受付は続けられます。該当する規程と原文を、競合の判断を任された役員に渡してください。

役員が適用する料金を決めたら、事務局は判断の対象範囲、比較した料金規程、採用した規程、根拠条項、理由、決定日時、役員の任命と署名済み議事録を登録します。規程の確認担当者が議事録と登録内容を照合してから、その手続を含む版を大会で採用します。会計担当者は採用した料金規程で新しい登録要求を送ってください。納付義務を登録すると、適用した規程の版と決定 ID が残ります。同じ案件・通貨の収納と返金にも、この版を使います。

「My receipts」に表示されるのは、自分が電子台帳に入力した申告です。一覧を取得できなかった場合は「Refresh list」で再取得します。受付を締め切る前に、他の窓口で受領した申告と、電子台帳に未入力の紙の受付票も確認してください。

大会の登録担当者は窓口を閉じた役員の確認書と紙台帳を集め、事務用 Node の配布物で受付範囲を記録します。登録した窓口と電子台帳の位置を確認するには、次のコマンドを使います。

```sh
node packages/saika-node/src/receipt-coverage-desk.mjs inputs --registrar registrar.json --scope scope.json
node packages/saika-node/src/receipt-coverage-desk.mjs confirm --registrar registrar.json --command confirmation.json
node packages/saika-node/src/receipt-coverage-desk.mjs review --registrar registrar.json --coverage COVERAGE_UUID
```

`confirm` には、窓口ごとの確認番号、役員の任命、署名済み資料を照合して承認したコマンドを渡します。紙の受付票が未入力なら、その番号を控え、窓口名を `unknownChannels` に残してください。担当者が交代しても、未入力の番号は台帳に残ります。窓口の受付票をすべて入力したと報告するには、残っている番号ごとに案件 ID を示してください。

同じ窓口で複数の種目を受け付ける場合、`review` の `SCOPE_UNCHANGED` は、確認後に届いた申告がすべて対象範囲の外だったことを示します。確認時の受付番号と現在の受付番号はどちらも表示されます。対象種目に関係する申告が届いたら、その種目の受付を再確認してください。大会全体を対象とする申告は各種目の確認にも影響します。

`review` の `PAPER_ATTESTED` は、紙台帳を確認した時点の記録です。同じ受付範囲で別の確認を記録すると、以前の紙台帳の表示は `CHANGED` になります。`CHANGED` と表示された窓口では、元の記録を残し、現在の台帳と照合してください。後から届いた申告は元の受領時刻で入力し、あらためて受付範囲を確認します。申告の受理や成績の公表は、それぞれの担当者が判断します。

最終成績の候補を準備する担当者は、別端末から受付状況を確認できます。管理者は対象の受付範囲に成績の `scopeId` を設定し、登録担当者が窓口を再確認します。候補の担当者には、その `scopeId` と `inputs` に表示された `scopeDigest` を指定して `candidate-preparer` の権限を付与してください。

```sh
node packages/saika-node/src/receipt-coverage-desk.mjs candidate --preparer preparer.json --scope-id RESULT_SCOPE_UUID
node packages/saika-node/src/receipt-coverage-desk.mjs candidate --preparer preparer.json --command create-candidate.json
```

1 行目で現在の受付確認 ID を取得します。2 行目は候補作成用のコマンドに記載した受付確認 ID を台帳と照合します。`PAPER_OUTSTANDING` が出たら窓口に未入力の受付票を照会してください。`COVERAGE_CHANGED` が出たら新しい受付確認 ID で照合し直します。照合が済むと `CASE_COVERAGE` が返ります。案件の判断と成績の公表には、それぞれの手続が必要です。

受付端末が使えないときに備え、事務用配布物の `packages/saika-node/deploy/paper-intake.html` をブラウザーで開いて印刷し、窓口の連絡先を記入しておきます。紙で申告を受けたら、受付番号、申告と受領の日時、時刻の根拠、原資料の保管先を記録してください。後日 Director に入力した担当者は、電子台帳の受付番号を用紙に追記します。

台帳や端末の復旧は技術担当者に依頼します。申告の受理や裁定を求められたら、大会が任命した役員に取り次いでください。会場の安全に関わる申告は、大会の手順に従い、指定された安全担当者に連絡してください。紙の受付票には担当別の連絡先、実際に引き受けた人と日時、未確認の事項を記録します。

管理者の不在や鍵の紛失で電子受付を使えないときは、紙の受付に切り替え、中断した時刻を記録してください。会場の復旧手順で指定した保管担当者に連絡し、原本と受付控えを引き渡します。台帳を読む権限がある保管担当者は、バックアップを作成し、別に保管していた受付控えと照合してください。台帳を読めない場合は、元の記録媒体を保管します。電子受付の再開には、権限のある管理者と有効な認証情報が必要です。

紙や口頭の申告を後日入力する場合は、「Time sources and uncertainty」で申告、受領、事象の各時刻について根拠を記録してください。元の記録日時、時刻の不確かさ（ミリ秒）、根拠資料を個別に入力できます。時刻やその精度が分からなければ空欄にします。当事者の追記では「Submission time evidence」を使います。担当役員は受付詳細の「Time evidence」と「Entered at」で元の記録と入力日時を照合し、大会の手続に従って期限を判断してください。

受付画面に「STORAGE_FAULT」と表示されたら、申告の原本を手元に残し、Node の管理者に保存先の空き容量と書き込み権限を確認してもらいます。復旧後は受付画面の「Look up this filing」で同じ案件の受付番号を確認してください。受付記録が見つからない場合は「Retry receipt」で元の申告を再送します。

当事者の説明、回答、取下げの申出を追記するには、対象の受付を開き、「Case history」で種類と内容を登録します。案件の履歴には各版の内容が残ります。別の端末から先に追記されたときは、最新の履歴を確認してから再送してください。取下げの申出も履歴に残ります。受理、裁定、終結は大会が定めた手順で行ってください。

案件の付託先を記録したときに事務用 Node が `REVISION_EXHAUSTED` を返した場合、案件または付託履歴の版番号が上限に達しています。今回の変更は保存されていません。元の受付番号で直前の記録を確認し、未入力の内容を紙の受付票に残してください。

翻訳を訂正するときは「TRANSLATION」を選び、原文のハッシュ、言語、翻訳者、版、確認状態を指定して訂正文を追記します。原文が同じ案件の提出記録なら、「Case history」の「Record digest」を使えます。翻訳は原文が届く前にも登録できます。審理で使う資料の確定には原文が必要です。担当役員は「Manage assigned cases」で案件を開き、「Corrected translation」に表示された記録番号を受付担当者に伝えてください。原文と各版を照合し、訂正が裁定理由、相手に伝わった内容、期限に影響するかを大会の手続に従って判断します。

口頭の判断について証言が食い違う場合は、「Case history」で「External decision evidence · Unverified」と表示された各記録を確認します。申告された判断者と時刻、原資料のハッシュ、証言を入力した担当者をそれぞれ確認してください。どの証言を採用するかは、権限のある担当者が原資料に照らして判断します。

紙や口頭の裁定を事務案件に採用する場合は、食い違う証言も含めて案件の証拠を確定します。原資料の受付担当者や当時の判断者とは別の担当役員が、当時の任命、適用規程、判断の理由、対象案件、通知の記録を照合してください。原資料で裏付けられない証言は、未検証のまま保管します。

確認した役員は事務用 Node の `VerifyExternalDecision` で採用する記録と根拠資料を指定します。判断時刻が不明な場合は、元の裁定の時刻を空欄にします。確認記録には資料で裏付けられる期間を入力してください。採用後は裁定に記載された当時の判断者と、確認記録に記載された今回の担当役員を照合してください。裁定の適用と送達は、それぞれの手続で記録します。

外部機関から出場資格やクラス分けの通知書が届いたら、「Case route」で「Eligibility」または「Classification referral」を選びます。原本を案件に添付し、発行機関、文書番号、対象者、適用開始日を要旨に転記してください。発行日時は別に記録します。決定者の個人名が分からない通知書は「EVIDENCE」で登録し、発行機関を記載してください。大会での扱いは所管の担当者が判断します。

クラス分けを求められた場合は専門機関に照会してください。会場の審理で判断できるのは紹介の手続です。要旨には外部機関の通知を特定できる情報を記載し、診断や病歴は記入しません。

上訴は「Case route」で「Appeal」を選びます。対象の裁定 ID が分かる場合は「Decision ID (if known)」に入力してください。通常の上訴が認められない案件でも、申出を記録できます。上訴の担当者は「Appeal procedure」の「Automatic stay on filing」で、受付に伴う執行停止の定めを確認します。「None」の場合、受付だけでは元の裁定の効力は変わりません。

大会が採用した国内規程に基づき、選手を別種目の事務に任命する場合は、該当する条項と本人の全出場種目を確認します。受付用 Node に本人の出場記録を保存してください。記録には大会 ID、本人の ID、名簿の基準日時、すべての出場種目の ID を記載します。任命の承認記録には採用規程の改訂番号と条項、出場記録のダイジェストを指定します。本人の出場種目を含む任命や、大会全体を担当する任命は登録できません。

登録した担当者は任命 ID と世代を指定して当時の確認者、担当種目、規程と出場記録を照合できます。出場種目や適用規程が変わった場合は任命を再審査し、必要に応じて終了または再任を記録してください。

事務の委任を登録する担当者は、委任状と大会で採用した規則の条項を照合します。受付用 Node の `RecordDelegation` には双方の任命 ID、対象業務、期限、根拠資料を指定します。承認記録には双方の任命世代、対象範囲、開始日時、再委任の可否を記入してください。再委任には、再委任を認めた元の委任状の ID と、新しい委任状が必要です。根拠を確認できない場合は、任命主体に正式な任命を求めてください。

委任元の任命が終了した後に新しい議事録を登録するには、有効な任命または委任が必要です。登録済みの委任状と議事録は、それぞれの記録を閲覧できるアカウントで引き続き確認できます。

裁定後に決定者の資格を疑う資料が届いたら、元の裁定 ID、決定者の任命 ID、発行時の任命世代を確認します。大会の手続に従い、再審査の申出を別の案件に登録して根拠資料を添付してください。任命主体が任期の終了を決めた場合は、登録担当者が終了の理由と効力の発生日時を記録します。再審査の担当役員は両方の案件を関連付け、元の裁定の対象範囲や通知記録を確認できます。

紙資料を電子化したファイルは、管理者が Node の `receipt-evidence.mjs submit` を使って既存の案件に添付できます。紙の資料番号、採取者、採取日時、ページ・表裏・向き、保管先、引き渡しの記録を `RecordPartySubmission` の `text` に転記してください。受付画面の案件履歴で原資料の記録を読み返せます。口頭の判断を報告する証言書には `RecordExternalDecisionEvidence` を使い、証言ごとに原資料、申告された判断者と時刻、証言の要旨を登録してください。後日持ち込まれたファイルと原本を照合するには、同じ案件 ID と追記 ID を指定して `compare` を実行します。

他会場から記録媒体で届いた成績ファイルは、中央の受付担当者が案件の参考資料として保管します。提出者、会場、申告された版、受領日時、出所と署名の確認状況を申述に記入し、受け取ったファイルをそのまま添付してください。版の異なるファイルは同じ案件に別々に添付します。再提出された写しは元の追記 ID で照合できます。添付した成績は中央の公式集計には入りません。

登録済みの会場から本部へ成績を提出するときは、事務用 Node の配布物で次のコマンドを使います。管理者は、大会で使う規則と集計プログラムの版、会場ごとの予定エントリーを本部に登録します。会場の提出担当者には、対象範囲で有効な任命と提出権限が必要です。

```sh
node packages/saika-node/src/venue-results-desk.mjs status --enrollment venue.json --scope-id RESULT_SCOPE_UUID
node packages/saika-node/src/venue-results-desk.mjs attach --enrollment evidence.json --scope scope.json --command submission.json --file results.json
node packages/saika-node/src/venue-results-desk.mjs submit --enrollment venue.json --command submission.json
node packages/saika-node/src/venue-results-desk.mjs status --enrollment meet.json --scope-id RESULT_SCOPE_UUID
node packages/saika-node/src/venue-results-desk.mjs candidate-sources --enrollment meet.json --command create-candidate.json
```

会場の担当者は、自会場の予定エントリーと直前の提出 ID を確認します。成績原本を添付し、提出後に受付控えを保管してください。本部の担当者が最後のコマンドを実行すると、各会場の提出 ID、成績の版と申告値を確認できます。未提出の会場には `AWAITING_SUBMISSION`、提出分に成績がないエントリーには `MISSING_ENTRY` と表示され、成績欄は空になります。会場が欠場を申告した場合は、その申告値が残ります。

本部で候補を作成する担当者は、`candidate-sources` に作成予定の候補のコマンドを渡します。大会が採用した公表手続と指定の受付確認が有効なら、`inputSubmissionIds` に照合を通った会場の提出 ID が入ります。規則版や計算根拠が異なる会場、結果の欠落や未決案件がある会場は、`sources` の理由と提出 ID を確認し、必要に応じて会場に原資料を照会してください。用途に合う手続を特定できない場合や受付確認が古い場合、入力一覧は空になります。照合結果の `cutDigest` を控えてください。

競技後の会場報告を参考帳票にまとめるときは、公表目的に `LIVE_INFORMATION` を指定します。本部の管理者は担当者の登録に対象範囲と `prepareCandidates: true` を指定します。

```sh
node packages/saika-node/src/result-candidate-desk.mjs input --enrollment meet.json --command candidate.json
node packages/saika-node/src/result-candidate-desk.mjs create --enrollment meet.json --command candidate.json
node packages/saika-node/src/result-candidate-desk.mjs review --enrollment meet.json --job JOB_UUID
node packages/saika-node/src/result-candidate-desk.mjs export --enrollment meet.json --candidate CANDIDATE_UUID --output venue-results.html
```

`input` で受付確認の ID と未解決の案件数を確認し、返された `dependencyRevision` をコマンドの `expectedDependencyRevision` に転記します。`create` の控えには、ジョブ ID、公表予定 ID、予定版が記載されます。`review` で `SUCCEEDED` を確認したら、`export` で新しいファイルに保存してください。掲載を保留した会場には理由を表示します。公式順位の確定や公表は別の手続です。

帳票の作成中も、本部で新しい案件を登録できます。受付控えや公表済みの成績表も照会できます。

生成を中止するときは、`review` で確認した `jobRevision` を `expectedJobRevision` に指定します。同じツールで `cancel --enrollment meet.json --command cancel.json` を実行してください。中止の要求が届く前に生成が完了した場合は、控えのジョブ ID で帳票を取得できます。中止したジョブの予定版は欠番として残ります。

競技後に役員が確認した個人予選の成績から最終結果の候補を作るには、`FINAL_RESULTS` を指定します。各会場の担当者は確認に使った原資料を提出票に添付します。各エントリーの `qualification` に原資料のダイジェスト、成績区分、確定した数値を記入してください。合計点とシリーズ得点は 0.1 点単位の整数で記録します。

紙の集計表から転記するときは、紙面の写しを添付し、候補の「原資料の SHA-256」と写しのダイジェストを照合します。エントリー ID を手掛かりに、合計とシリーズ得点を紙面と見比べてください。転記を訂正する場合は、同じ原票を参照した新しい成績版を作り、直前の提出 ID を指定して提出します。訂正後の会場提出 ID とエントリー ID を指定して、次のコマンドで直前の提出と比較できます。

```sh
node packages/saika-node/src/venue-results-desk.mjs compare-entry --enrollment venue.json --submission SUBMISSION_UUID --entry ENTRY_UUID
```

`differences` に変わった項目と訂正前後の値が表示されます。`before` と `after` の受付控えで提出担当者と任命 ID を確認してください。別の訂正文書を根拠にした場合は、各成績版の `sourceDigest` を対応する原資料と照合します。

保存済みの予選原資料を再取得したときは、会場担当者が `ImportManualEvidence` で照合できます。原資料と、対象のエントリー・成績版・原資料の SHA-256 を記した会場成績表（`VenueResultSheet`）を用意します。原資料の SHA-256 は `sourceArtifactDigest`、会場成績表の SHA-256 は `recordManifestDigest` に指定します。電子媒体から復元した原資料は `originKind` に `OFFLINE_MEDIA`、紙面の写しは `PAPER` を指定します。

```sh
node packages/saika-node/src/venue-results-desk.mjs attach-source --enrollment evidence.json --scope scope.json --command import.json --file archived-original
node packages/saika-node/src/venue-results-desk.mjs attach-source --enrollment evidence.json --scope scope.json --command import.json --file venue-sheet.json
node packages/saika-node/src/venue-results-desk.mjs import-source --enrollment venue.json --command import.json
node packages/saika-node/src/venue-results-desk.mjs input-status --enrollment venue.json --job IMPORT_UUID
```

提出内容の対応表を読み取れない場合、会場の担当者は `input-status --job IMPORT_ID` で隔離理由と原資料・対応表のハッシュを確認してください。対応表を直したら、新しい取込 ID で提出します。`ARCHIVE_READER_BUSY` は別の対応表を読み取り中という意味です。読み取りが終わったら同じ申請を再送できます。その間も事務窓口は別の届出を台帳に登録できます。

紙の補足と復元した電子記録が重なった場合は、双方の原資料と対応表を別々に登録します。担当者は登録番号、内訳、正式な提出記録を照合してください。重複を確認した取込担当者は `withdraw-input` で保留を解消できます。`CancelJob` には照合理由を記入します。`duplicateOf` に相手の取込 ID（`inputId`）、正式な提出 ID（`submissionId`）、原資料の SHA-256（`sourceDigest`）を指定してください。取下げの控えには相手の原資料への参照が残ります。内訳や登録番号が合わない項目は個別に確認してください。

控えには受付担当者と任命、対象のエントリー、原資料と成績表の SHA-256、照合した提出版の ID が残ります。`SAME_MEANING` なら承認済みの候補を公表できます。`PENDING` なら、会場担当者が原資料と提出済みの成績を照合してください。該当する訂正版を正式に提出すると、対応する受付だけが `CHANGED_MEANING` になります。本部は同じ範囲の保留がすべて解消してから、新しい候補を確認します。

対応付けに誤りがあったときは、同じ原資料を使った後続の正式な提出版で対象者の成績を確認します。撤回する受付担当者は権限を確認し、`CancelJob` に理由を記入してください。次のコマンドで送信します。控えに `QUARANTINED`、提出版の ID、担当者、理由が残ります。

```sh
node packages/saika-node/src/venue-results-desk.mjs withdraw-input --enrollment venue.json --command cancel.json
```

本部では、大会が採用した順位規則に従って同点者を比較します。インナーテンの数やシリーズ順の得点が必要な場合、その値が欠けていると `review` に対象のエントリー ID と理由が表示されます。会場に原資料を照会し、訂正版を受け取ってから新しい候補を作成してください。完全同点を同順位とする規則なら、帳票には同じ順位が記載されます。役員の判断が必要な規則なら、候補の作成は保留になります。

順位表を公表する大会では、候補を作成する前に最終結果の公表手続に閲覧対象と承認人数を登録します。承認者は事務用 Node の `result-candidate-desk.mjs` を使います。`inspect` で候補 ID とダイジェストを確認してください。`export` で帳票を開き、内容を確認してから `approve` で承認します。`club` は承認者 1 人で、同じ人が公表も担当できます。`audited` は別々のアカウントを持つ 2 人の承認が必要です。

公表担当者は結果を確定した役員の任命、対象範囲、確定の原資料を照合します。`attach` で原資料と確認記録を添付し、`certify` で公表してください。公表前に承認者の権限が切れたときは、有効な権限で再承認を受けます。登録済みの閲覧者は `published-export` で公表版を保存できます。会場から訂正が届いて `REVIEW_REQUIRED` と表示された場合は、訂正内容を確認して新しい版を公表してください。旧版は元の公表 ID で取得できます。

個人予選の速報を発行するときは、大会が採用した速報用の手続で候補を作成します。一般抗議や得点抗議が未決の場合、手続が注記を認めていれば、帳票に「未決の抗議があります」と表示されます。会場から届いた案件 ID を受付台帳で照合できないときや、得点の解釈が済んでいないときは、該当の原資料を確認してください。

承認者は `export` で速報の対象と注記を確認し、`approve` で承認します。公表担当者は `attach` で速報の発行根拠を添付し、`issue` で発行してください。正式に掲示した日時と証拠は、大会の手続に従って別に記録します。

訂正時は直前の提出 ID を指定し、新しい版を提出してください。`REVIEW_REQUIRED` が表示された会場は、本部が登録した規則または集計プログラムの版と異なります。公式順位を作成する前に根拠を確認してください。

資料の送信中に証明書の期限が切れたら、原本と送信に使った申告ファイルを保管してください。受付端末の証明書が期限切れの場合、管理者は証明書を更新し、旧証明書の権限を取り消します。元の担当者、大会、作業領域、権限を指定して新しい証明書を登録し、端末の接続設定を更新してください。受付用 Node の証明書か、その発行元の証明書が期限切れの場合は、Node の管理者に更新を依頼します。申告とアップロードが有効な間は、同じファイルで再実行すると、受信済みの続きから送信できます。

審理に使う資料の転送が中断したときは、案件に割り当てられた保全担当者が Node の `HoldEvidence` でアップロードを保全できます。保全中に転送期限を過ぎても、受信済みのバイトは残ります。保全記録から受信分を取得し、予定サイズと照合して未受信の範囲を確認してください。容量不足で新しい資料を保存できない場合も、保全中の資料は残ります。

資料の削除依頼が届いたら、受付担当者は対象の写しとその用途を案件への申述として記録します。保全担当者は Node の `GET /api/v3/resources/evidence-holds?caseId=案件ID` で保全対象と理由を照合してください。外部機関が所管する案件では、大会が採用した手続に従って指定先に付託します。依頼の受付と付託の後も、原資料の保全は続きます。

提出資料のハッシュや出所に食い違いがある場合は、保全担当者が案件と資料を指定し、理由を記録して保全します。事務用 Node の `receipt-evidence.mjs inspect-hold` に担当者の接続設定、案件 ID、保全 ID、アップロード ID を渡してください。受信時に申告されたサイズと SHA-256 を、実際に受け取ったデータの値と照合できます。`FAILED` は隔離中、`VERIFIED` は転送内容の一致を示します。署名者や出所は原資料で確認し、判断根拠を案件に記録してください。

資料の一部を回収できない場合は、照合結果の JSON を保存してください。受付担当者はそのファイルを同じ案件に添付し、欠けている部分と、回収不能と判断した根拠を記録します。担当役員は照合結果を審理資料に含めてください。裁定には、受信分で確認できた事実と、どの範囲を採用または除外したか、その理由を記載します。裁定を当事者に通知した後も、元の資料には実際の受信量が残ります。

保全の解除には、保存義務と係属中の手続を確認した記録が必要です。解除の決裁文書と理由を添えて `ReleaseEvidenceHold` を実行します。同じ資料に複数の保全指定がある場合、最後の指定を解除するまで受信分を保持します。

大会で定めた原資料の保存期限が来たら、保全担当者は事務用 Node の台帳で、どの帳票がその資料を使っているかを確認できます。会場提出資料または採用した計算規則の SHA-256 と、大会の保存記録にある期限（UTC）を指定してください。

```sh
node packages/saika-node/src/source-retention.mjs /office/ledger.sqlite3 sha256:HEX --retain-until 2026-12-02T10:00:00Z --follow
```

`WAIT_FOR_JOBS` の行には、作成待ち・作成中の帳票のジョブ ID と候補 ID が載ります。`--follow` を指定すると、該当する作業が終わった時点で保存方針を再確認します。保全指示が残っていれば `EVIDENCE_HOLD` の行で指示の ID を確認してください。`RETAIN_VERIFIED_ORIGINAL` は、確認済みの原本を台帳に残すという判定です。確認時刻と結果を大会の保存記録に添付してください。

交通や書類受付の予定を変えたい主催者は、元の予定表の版、変更理由、影響を受ける人・会場・期限を変更案に記載します。事務用 Node の `schedule-desk.mjs attach` で原本と引用資料を添付し、`file` で提出してください。`show` で提出時の案を確認できます。記録には、主催者が申告した会議の前後関係と、提出時に対象の範囲で登録済みだった引用議事録のハッシュが載ります。予定を改訂する前に、担当役員が適用条項、承認、関係者への通知を確認してください。

大会が事務予定の変更条項を採用している場合は、申請コマンドの控え、変更案、条項で指定した会議の議事録を案件に添付します。担当役員は、申請の受付時刻と議事録の開催時刻を照合します。時刻の誤差を考慮しても会議前と確認できた通常申請は、役員が書類受付や代表団の交通に関する予定表の改訂を承認できます。会議後の通常申請は再検討に戻します。時刻の前後が確かめられない申請は審理を保留します。

主催者は変更案を提出するときに通知先を指定できます。担当役員は影響先を確認し、主催者と関係者それぞれの受領を記録してください。通知が全員に届いた後、改訂した予定表または差戻しの控えを確認し、案件に反映した記録を残します。

技術会議の議事録は、任命された記録担当者が受付用 Node に保存します。開催時刻とその根拠、出席者の任命 ID、議事録原本を用意してください。`RecordTechnicalMeeting` では、議事録に記された提案、合意、正式決定を区別して登録できます。採用規則を改訂する場合は、大会の規則を別途確定してください。記録担当者は保存後も会議 ID から議事録原本を取得できます。

管理者は Director のユーザーデータフォルダーに `receipt-desk.json` を置きます。`origin` に Node の HTTPS 接続先、`workspaceId`、`meetId`、`principalId` に接続先と担当者の ID を指定します。`caFile`、`certificateFile`、`keyFile`、`bearerTokenFile` はそれぞれ認証局証明書、クライアント証明書、秘密鍵、トークンを保存したファイルのパスです。相対パスは設定ファイルの場所を基準にします。

接続先を登録するときは、管理者から別の経路で受け取った受付用 Node の公開鍵の SHA-256 値を、大会と作業領域の ID とともに照合してください。`receipt-desk.json` の `serverPublicKeySha256` にこの値を小文字の 16 進数で指定すると、接続のたびに公開鍵を照合します。証拠資料を照合するコマンドでは、受付担当と資料提出担当の両方の接続設定に同じ値を指定します。復元先で鍵を変更した場合は、新しい鍵を確認して接続設定を更新してください。

## 閉会後に役員報告を提出する

技術代表とジュリー委員長は、それぞれの任命で受付用 Node に接続します。管理者は大会が採用した手続に、役職ごとの宛先、根拠条項、対象案件の種類、送付方法を登録してください。提出期限が定められている場合は、その期限を定める規定も登録します。

事案報告と抗議・上訴簿は、大会の手続で作成担当の役職を指定します。事案報告には、申告された事実、発生・申告・受付の時刻、提出された資料への参照が載ります。抗議・上訴簿では、各案件の受付番号、受付時刻、台帳への入力時刻、申告方法を確認できます。上訴の対象として申立人が示した裁定も確認できます。

役員は `GET /api/v3/report-inputs/{policyId}` で、自分の報告に含まれる受付番号、裁定、通知、付託先、未了事項を確認します。

一部の種目を中止した大会では、案件ごとの種目 ID と裁定の版を照合し、どの種目の結果が有効かを確認します。古い報告書で案件の範囲が省略されている場合は、受付原本を参照してください。

内容を確認した時点の `cutDigest` を指定し、`GenerateOfficialsReport` で報告書を作成します。案件が更新されていたら、内容を確認し直してください。返されたジョブの `resultRef` から報告書を開き、同じ URL の末尾に `/document` を付けると原本を保存できます。

指定の方法で宛先に原本を送り、`RecordReportDispatch` に原本の `artifactDigest` と送付証跡を登録します。受領連絡が届いたら、送付記録の `entryId` を `dispatchId` に指定し、受領証跡を別途登録します。

## 案件を関連付けて外部機関に引き継ぐ

外部機関に案件を引き継ぐ役員は「Ballot desk」に接続し、「Manage assigned cases」から担当案件を開きます。同じ事象への申告をまとめて確認するには「Link cases」で案件を関連付けてください。「Review operation」を押し、各申告の受付番号と申告内容を照合してください。対象が違う場合は「Cancel」で入力に戻れます。「Confirm operation」で関連付けた後も、各申告の受付番号、当事者、受付時刻は個別に残ります。

申告を審理に回すには、「Manage assigned cases」で受付の種類と申告内容を確認し、「Route case for hearing」を選びます。「Adopted case procedure」には、その案件を担当できる役職と規則の ID が表示されます。受理を保留するときは「Leave undecided」のまま理由を入力し、「Review operation」で内容を確かめて「Confirm operation」を押してください。後から受理を決めるときは、案件を開き直し、「Review admissibility」で「Admit for hearing」を選びます。大会の規則が変わった場合は、最新の担当機関と規則を確認してから確定してください。

該当する規則が不明な申告は、「Case route」で「Matter not covered by the rules」を選び、申立人の説明を原文のまま入力します。審理担当者は、対象となる記録と似た事例を照合してください。参照した規則を発行年や改訂番号で特定し、検討した条項を示します。協議が必要な場合は、任命された役員の回答と根拠資料を裁定案に結び付けます。既存の条項が適用できるときは、その条項と判断理由を記録します。

上訴の担当者は「Manage assigned cases」で上訴案件を開き、元の裁定の版、通常上訴に関する条項、受理の可否を判断する機関を確認します。元の裁定がある案件の閲覧権限も必要です。「Route appeal for admissibility review」で理由を入力し、「Review operation」「Confirm operation」の順に押してください。振り分けた後も、受理の可否は未決です。

上訴中に書類の処理を一部停止する場合、担当役員は大会が採用した停止手続に従い、別の案件で元の裁定、上訴案件、停止する処理を指定します。台帳の担当者が停止命令の適用と根拠資料を記録すると、指定した処理が保留になります。ほかの書類は個別に照合できます。解除の裁定には、元の停止命令の ID と解除する処理を記載してください。同じ処理に別の停止命令もある場合、その命令を解除するまで保留が続きます。

担当を引き継いだ役員は、上訴案件の「Original decision notices」で元の受付番号と、裁定当時の上訴期限の規則を照合します。「Notice evidence」で通知を選ぶと、発送、受領、受取拒否、送達不能のどれを記録したか確認できます。「Occurred」はその事実が起きた時刻、「Entered in ledger」は台帳に記帳した時刻です。通知先、根拠資料、元の発送記録を確かめ、どの事実から期限を数えるかを担当役員が判断してください。送達記録を見るには、元の案件で通知を扱える任命も必要です。

締切時刻が決まっている上訴では、受付時刻と締切を照合した結果が表示されます。本人への送達から期限を数える規則では、申立人が受領した記録を選んでください。時刻の誤差を含めると期限の前後を区別できない場合は「Official time review required」と表示されます。担当役員は根拠資料と規則の条項を確認して、上訴を受理するか判断してください。

「BEFORE NEXT ACTION」の場合は、適用条項を確認し、申告と次の行為のどちらが先だったかを原資料で照合してください。画面には上訴受付時に提出した証拠の参照先が表示されます。資料がない場合は、担当役員が経過を確認します。

「Appeal procedure」の「Eligible claimants」で、元の裁定に適用された規則が誰に上訴を認めているか確認します。代理人による申告では、「Claimed relationship」に記録された本人との関係を委任状などの資料と照合してから、受理の可否を判断してください。

裁定案には認定した事実と判断理由を記入し、大会が採用した規則の版と条項を示してください。以前に入力した案で記載が欠けている場合は、元の案を履歴に残し、根拠をそろえた新しい案を審議します。

通常上訴を認めない条項に基づいて受理不能とする提案は、「Ballot desk」で確認できます。委員は元の裁定 ID、認定した事実、理由、根拠条項を読んでから投票します。裁定の発行後、担当者が上訴案件に結果を適用すると、受理状態が「INADMISSIBLE」に変わります。申立人への送達は別に記録してください。上訴の受付番号と元の裁定は保持されます。

元の裁定に適用された規則が誤記更正の担当機関を指定している場合、「Appeal procedure」にその役職、権限を定めた規則の ID と版が表示されます。通常上訴の受理を判断する機関は「Admissibility authority policy」で確認してください。受理不能の裁定には、元の裁定 ID、根拠条項、誤記更正の窓口の有無が記録されます。申立人に送達する際は、この内容を伝えてください。

送達した裁定の JSON 写しで認定事実や理由を誤って転記した場合は、更正権限を持つ役員が原本と照合し、同じ受取人へ正しい写しを発送します。事務用 Node の `RecordDecisionNotice` に元の通知 ID、更正権限の規則と版、訂正した欄、理由を入力してください。「Notice evidence」で元の通知と訂正箇所を確認できます。正しい写しの受領は、発送とは別に記録してください。裁定の内容を変える申立ては、元の規則が定める再審査窓口で扱います。

裁定で議事録の追補などを手作業で行う場合、審議画面の「Manual outcome」に作業内容と根拠資料が表示されます。発行後は「Manage assigned cases」で案件を開くと「Manual reconciliation required」と表示されます。担当者は、裁定を受け取った時点で「RECEIVED」、保存した時点で「STORED」を事務用 Node に記録できます。指示された作業ごとに原資料と実際の結果を照合し、確認内容と証拠を添えて「APPLIED」を記録してください。役員がすべての作業の「APPLIED」を確認すると、案件の「Decision effects」が「applied」に変わります。裁定の送達は別途記録してください。

発行済みの裁定を再審査するときは、元の裁定に適用された規則で再審査を許可できる役員を確認し、「Reconsideration」を選んで案件を登録します。担当役員は「Ballot desk」で対象案件、元の裁定、許可の範囲を確認して許可を発行します。許可の適用を確認した後、元の案件で追加資料を含む証拠を確認し、新しい裁定を発行してください。旧裁定と公表済みの成績は引き続き閲覧できます。

同じ裁定で複数の選手の事後成績を訂正するときは、裁定案に各選手の出場 ID、担当会場の Node ID と世代、訂正前の会場成績の版を記録します。各会場の担当者は、指示された欠場（DNS）、棄権（DNF）、失格（DSQ）の区分と根拠資料を訂正版に添え、該当する出場 ID の行に「APPLIED」を記録して提出してください。会場が裁定を保存した時点では「STORED」を記録できます。一部の選手だけ訂正が済むと「Decision effects」に「partially applied」と表示されます。役員が全員分の適用記録を確認し、送達と案件の終結を済ませるまで、正式成績の発行は保留されます。

中央と会場が別々の台帳を使う場合は、会場の担当者が出場 ID ごとに中央の署名付き裁定を取得し、会場の台帳に訂正版を保存します。次に、原資料と会場の署名が付いた同じ版を中央へ提出します。未提出の会場がある間は、Director の「Decision effects」で対象の出場 ID を確認できます。再接続後に訂正版を提出し、全員分の適用記録を確認してください。

会場で訂正版を保存した後に古い署名付き裁定が届くと、再提出時に `ENTRY_ORDER_SUPERSEDED` と表示されます。元の裁定は中央の記録で閲覧できます。現行の裁定 ID と対象の出場 ID を確認し、会場の台帳で適用済みの版を照合してください。

書類の写しを一時的に別の窓口で渡す場合、担当役員は、大会が採用した条項と自身の任命を確認します。裁定案には、元の窓口、変更先、適用期間、受取人への影響、再確認が必要になる条件を記録します。窓口の変更には、大会の適用範囲と根拠条項を含む変更内容を照合するためのダイジェストを使います。

「Manage assigned cases」で案件を開くと、窓口名、根拠条項、期間、読み込み時点の状態を確認できます。「Reload case」で表示を更新してください。指定された受取人全員の受領を記録すると、期間内は「within approved period」と表示されます。期限に達すると「expired」に変わります。交付を後から記録する場合は、全員の受領後で適用期間内に交付を確認した日時と証拠を提出してください。

照合と送達が済んだ案件は「Manage assigned cases」で開き、「Close resolved case」を選びます。終結理由を入力して「Review operation」を押し、裁定と送達記録を確かめてから「Confirm operation」を押してください。未処理の上訴や期限の確認が残っている場合、または照合後に資料が追加された場合は終結できません。終結した案件には、担当者、理由、照合と送達の記録が残ります。

大会が外部機関への紹介を役員個人の判断に委ねている場合は、任命された本人が「Ballot desk」の「Review individual decisions」を開きます。「Review proposal」で提案を選び、事実、理由、紹介先、適用条項と証拠を確認してください。大会が協議を求めている場合は、回答がそろってから裁定を発行できます。

担当の技術代表が不在になった場合は、大会の手続に従って代行者の任命を登録し、その人に案件を割り当てます。代行者は元の受付番号と審理資料を照合してください。

「Deciding appointment」で今回の任命を選び、「Issue individual decision」を押します。紹介先を確認して「Confirm individual decision」を押すと、裁定 ID が表示されます。確認中に任命や案件が変わったときは、提案を開き直してください。書面で異議が届いたら別の案件として登録し、元の案件に関連付けます。合議で審理する場合は、新しい提案について委員が投票します。

専門機関に判断を委ねる案件では「Select referral procedure」で窓口名を確認し、大会が採用した手続を選びます。選択後に手続が改訂された場合は、案件を開き直して窓口名を確認してください。「Record external referral」で紹介先と理由を記録します。紹介状や資料は大会が指定した方法で届けてください。引継ぎ後は「Close with handover」で引き受けた人の ID、次の作業、受領と通知の証拠を記録します。元の裁定について未決の上訴や送達の確認が残っていると、終結方法は「Closed with outstanding work」に限られます。残っている作業を1行に1件ずつ入力してください。「Review operation」で内容を確認し、「Confirm operation」で確定します。

大会が採用した規則に救済の定めがあっても、ソフトウェアでその手続を扱えない場合は、受付番号、申告の原文、添付資料を保管してください。担当役員は大会が指定した外部の手続に照会し、回答が届くまで判断を保留します。

受付担当者は外部から返った資料と受付時の添付原本を次のコマンドで照合できます。「Intake details」を開き、「Referenced materials」から対象の SHA-256 を選び、先頭の `sha256:` も含めて指定します。

```sh
node packages/saika-node/src/receipt-evidence.mjs compare --clerk clerk.json --submitter evidence.json --case CASE_ID --intake-document sha256:DIGEST --file returned.pdf
```

`MATCH` は手元の資料と保存済みの添付原本の内容が一致したことを示します。`DIFFERENT_BYTES` の場合は両方の資料を保管し、違いを担当役員に伝えてください。照合は読み取り専用です。

予定変更の受付時に提出された日程表で、同じ選手の出場時間が種目間で重なっていないか確認できます。日程表は大会の `meetId`、予定版 `scheduleRevision`、出場枠の配列 `slots` を含む JSON です。各枠には選手の `personId`、種目の `eventId`、UTC での開始日時 `startsAt` と終了日時 `endsAt` を記載します。

受付時の日程表の SHA-256 を指定して照合します。

```sh
node packages/saika-node/src/receipt-evidence.mjs check-schedule --clerk clerk.json --submitter evidence.json --case CASE_ID --intake-document sha256:DIGEST
```

`OFFICIAL_REVIEW_REQUIRED` の場合は、担当者が選手ごとに表示された出場枠を照合し、必要な変更を大会の手続で決定してください。ある枠の終了と次の枠の開始が一致する場合、時間の重なりはありません。日程表の変更後は、新しい資料を指定して照合し直してください。

大会終了後に未了案件を引き継ぐ場合、管理者は後任者の証明書を登録し、後任者のアカウントに担当案件の権限を付与します。後任者の任命には対象範囲、職務、有効期間を記録してください。前任者の権限を取り消した後、後任者は自分のアカウントで元の受付番号、引き受けた人の ID、残っている作業、受領と通知の証拠を照合します。

紹介を記録した人と日時は「Referral record」で確認できます。「Handover evidence」を開くと、案件を閉じた人と日時、受領の証拠、通知の証拠が表示されます。各資料の種類とダイジェストを、窓口が保管する原資料と照合してください。

## 外部機関への紹介について投票する

大会で採用した規則と役員の任命を、あらかじめ Node に登録します。権限を持つ役員が資料と提案の版を固定し、審議を開きます。管理者は Director のユーザーデータフォルダーに、投票用の `ballot-desk.json` を置きます。接続先と証明書ファイルの指定方法は受付用と同じです。案件を担当する `procedure-official` の証明書とトークンを指定します。`principalId` には Director のアカウント ID を、`personId` には任命された本人の ID を設定してください。

投票する役員は「Championships」から「Ballot desk」を開き、「Connect to ballot desk」で接続します。大会と本人の ID を確かめ、一覧から案件の審議を選んでください。提案の理由、適用条項、紹介先、審理に使う資料を確認し、賛否を選んで「Cast ballot」を押します。大会の規則が棄権を認める場合は「Abstain」も選べます。締切前の差替えが認められている場合は、自分の現在の票を確認し、新しい選択肢を選んで「Replace ballot」を押してください。

「Attendance on panel revision」には、現在の委員構成の版、出席記録の人数、自分の出席状況が表示されます。回避の記録がある場合は、その旨も表示されます。委員交代後は審議の版と委員構成の版を照合し、引き継いだ委員の出席を議事録などで確認してください。

裁定の発行前に委員の任期が満了した場合、後任は元の受付番号で未決の案件を確認できます。交代を担当する役員は後任の任命が対象種目を含むことを確認し、交代理由と根拠資料を Node に登録してください。出席と利害関係を再確認したら、新しい構成で審議を開き、各委員が再度投票します。

委員が当事者との利害関係を申告したときは、別の担当役員がその委員の回避の要否を確認します。交代が決まったら、後任の任命、交代理由、根拠資料を記録してください。申告と判断を含む最新版の案件記録を確定し、後任の出席を記録してから再投票します。交代前の票は履歴に残ります。

締切の権限がある役員は「Close voting」を押し、表示された投票の版を確認します。未投票のまま締め切る理由を求められた場合は、その理由を入力し、「Confirm close voting」で確定します。「Closed ballot cut」に確定した票集合の ID が表示されます。裁定の発行にはこの ID とダイジェストを使います。接続が途切れたときは、再接続して記録を確かめてください。
