---
description: 主催者の申請、技術会議の議事録、選手の出場枠の重複、延期後の任命、未開始の予定と会議室の返却を照合する手順です。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 日程変更・延期・取り消しと技術会議

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

受付や代表団の交通を変更する場合は、元の予定表と変更案を別々に保管します。主催者は案を提出し、担当役員が適用条項と証拠を照合します。変更を決めた後は、関係者への通知と反映をそれぞれ記録します。

## 技術会議の議事録を登録する

技術会議の議事録は、任命された記録担当者が受付用 Node に保存します。開催時刻とその根拠、出席者の任命 ID、議事録原本を用意してください。`RecordTechnicalMeeting` では、議事録に記された提案、合意、正式決定を区別して登録できます。採用規則を改訂する場合は、大会の規則を別途確定してください。記録担当者は保存後も会議 ID から議事録原本を取得できます。

記録担当者には `meeting-recorder` と同じアカウントの `evidence-submitter` を用意します。会議 ID を対象に `minutesDigest`、対象範囲、出席者の任命 ID を指定します。会議の時刻と根拠は `heldAt` に記入し、不明の時刻は `null` にします。

`minuteEntries` は `PROPOSAL`（提案）、`AGREEMENT`（合意）、`REPORTED_FORMAL_DECISION`（報告された正式決定）を区別します。同じ会議 ID と同じ内容の再送では元の記録を取得できます。内容が異なれば競合します。原本は返された参照先に `/minutes` を付けて取得します。

## 変更案を提出して確認する

主催者の[登録](./ENROLLMENT.md#権限と担当範囲)には、対象の範囲で `ProposeScheduleChange` ができる `ORGANIZER` の任命を使います。提出には `schedule-organizer`、資料の添付には同じアカウントの `evidence-submitter` が必要です。[権限ごとの接続設定](./EVIDENCE.md#端末の接続設定)も確認してください。

`proposal.json` に v3 の `ProposeScheduleChange` コマンドを用意します。対象は提案 ID です。元の予定表の版、変更理由、対象範囲、変更案のダイジェストを記載します。引用資料は `evidenceRefs` に指定し、変更案には影響を受ける人・窓口・会場と交通手段、期限を明記します。

```sh
node packages/saika-node/src/schedule-desk.mjs attach --enrollment evidence.json --command proposal.json --file change.pdf
node packages/saika-node/src/schedule-desk.mjs file --enrollment organizer.json --command proposal.json
node packages/saika-node/src/schedule-desk.mjs show --enrollment organizer.json --proposal PROPOSAL_ID
```

変更案と引用資料ごとに `attach` を実行し、`file` で提出します。`show` では、提出した主催者が原案を確認できます。記録には主催者による会議との前後関係の申告と、提出時に対象範囲で登録済みだった引用議事録のハッシュが残ります。一覧が空の場合、会議との前後関係は未確認です。

### 通常の申請を審査する

大会が事務予定の変更条項を採用している場合は、申請コマンドの控え、変更案、条項で指定した会議の議事録を案件に添付します。担当役員は、申請の受付時刻と会議の開催時刻を照合します。

| 通常申請の扱い     | 担当役員の確認                                                               |
| ------------------ | ---------------------------------------------------------------------------- |
| 開催前             | 書類受付や代表団の交通に関する改訂を承認できる                               |
| 開催後             | 再検討に戻す。承認しようとすると `ORDINARY_TIMETABLE_CHANGE_AFTER_MEETING`   |
| 前後を確定できない | `OFFICE_TIMETABLE_TIMING_UNRESOLVED`。根拠と時刻を確認するまで判断を保留する |

開催時刻には `OFFICIAL_ATTESTATION`、根拠資料と誤差が必要です。誤差の範囲に受付時刻が含まれる場合は判断を保留します。議事録の登録時刻が、誤差を考慮した開催時刻の下限より前の場合も同様です。たとえば誤差が前後 20 ミリ秒で、ミリ秒未満の端数がない場合、差が 20 ミリ秒なら未確定、21 ミリ秒なら前後を区別できます。

主催者は変更案を提出するときに通知先を指定できます。担当役員は影響先を確認し、主催者と関係者それぞれの受領を記録してください。通知が全員に届いた後、改訂した予定表または差戻しの控えを確認し、案件に反映した記録を残します。

### 同じ選手の出場時間を照合する

予定変更の受付時に提出された日程表で、同じ選手の出場時間が種目間で重なっていないか確認できます。日程表は大会の `meetId`、予定版 `scheduleRevision`、出場枠の配列 `slots` を含む JSON です。各枠には選手の `personId`、種目の `eventId`、UTC での開始日時 `startsAt` と終了日時 `endsAt` を記載します。

`slots` は 1 件以上です。終了は開始より後にします。大会全体または指定種目の範囲で受けた原本を使います。エントリーと試行を記載する場合は `entryId` と `attemptId` を組で指定し、試行ごとに異なる `attemptId` を使います。

受付時の日程表の SHA-256 を指定して照合します。

```sh
node packages/saika-node/src/receipt-evidence.mjs check-schedule --clerk clerk.json --submitter evidence.json --case CASE_ID --intake-document sha256:DIGEST
```

`OFFICIAL_REVIEW_REQUIRED` の場合は、担当者が選手ごとに表示された出場枠を照合し、必要な変更を大会の手続で決定してください。ある枠の終了と次の枠の開始が一致する場合、時間の重なりはありません。日程表の変更後は、新しい資料を指定して照合し直してください。

`NO_OVERLAP_IN_FILED_TIMETABLE` は、指定した資料の中で同じ選手の異なる種目の間に重複が見つからなかった状態です。資料に含まれない予定は別途確認します。

## 受付窓口や交通を延期する

悪天候で受付窓口や代表団の交通を延期するときは、大会が採用した延期条項と担当役員の任命を確認してください。主催者は変更前の予定表、交通障害などの根拠資料、改訂案を提出します。受付担当者は、申請コマンドの控えとこれらの資料を予定変更の案件に添付します。

担当役員は判断案の `officePostponement` に元の予定表と改訂案の版、提出資料のダイジェスト、通知先、延期後の日時を記入します。日時が未定なら `postponedUntil` は `null` とします。採用条項に定めた担当者が同じ判断案と証拠に基づいて協議した後、役員が決定を発行します。指定した全員への送達を確認し、承認された改訂版を添えて事務上の反映を記録してください。

### 延期後の受付を再開する前に

受付を翌日に延期した場合は、日程の担当者が、延期の決定 ID と使用予定の日程表を指定して照合します。`--planned-end` には、延期後の受付終了予定を UTC で指定してください。

```sh
node packages/saika-node/src/enrollment.mjs check-window --config node.json --request organizer.json --certificate organizer.pem --planned-end "$PLANNED_END_UTC" --postponement DECISION_ID --timetable revised-circular.pdf
```

決定の通知・適用状況、日程表の版、採用規則、再開時点の任命、接続権限の有効期間を確認できます。`coversWindow` が `false` の場合は、`issues` に示された項目を確認してください。前日の申請と決定は保存し、追加の変更が必要なときは改訂後の版を指定して別の申請を提出します。

`postponement.appointmentCheckedAt` は延期後の再開時刻と確認時点の遅い方です。秒未満も含めて、その時点で任命と委任が対象の業務に有効か確認します。[接続権限と証明書](./ENROLLMENT.md#終了予定の24時間後まで有効か確認する)は延期後の終了予定からさらに 24 時間必要です。

| `issues` の値                                                                | 対応                                                                                    |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `POSTPONED_INTAKE_TIME_UNKNOWN`                                              | 再開時刻が未定で `appointmentCheckedAt` は `null`。再開時刻を確定してから任命を照合する |
| `WINDOW_ENDS_BEFORE_POSTPONED_INTAKE`                                        | 確認対象の開始と同時刻か、それより前に終了する。終了予定を確認する                      |
| `ORGANIZER_GRANT_REQUIRED`、`ORGANIZER_MANDATE_AT_REOPENING`                 | 主催者の登録と、再開時に有効な任命、世代、担当範囲を確認する                            |
| `POSTPONED_TIMETABLE_DIFFERS`                                                | 手元の日程表が承認された改訂版と一致しない。原本を照合する                              |
| `POSTPONEMENT_DECISION_REVIEW_REQUIRED`、`POSTPONEMENT_RULE_REVIEW_REQUIRED` | 延期の決定、通知の受領、適用、現在の採用規則を担当役員と照合する                        |
| `OFFICE_READ_ONLY`                                                           | 運用中の台帳と設定を確認する                                                            |

## 未開始の実施回を延期する・取り消す

管理元の `ACTIVE` の Node で `nodeId` と `ownerEpoch` を設定し、`scheduledRuns` に `scope` と `run` を登録します。初期状態は `PLANNED`、`lifecycleEpoch` と `controlRevision` はどちらも文字列 `"0"` です。初回に予定が保存され、同じ設定で再起動した場合はその後の決定も保たれます。

`ChangeRunLifecycle` では現在の世代と制御版を指定します。処理後は `GET /api/v3/resources/runs/{id}` で状態を確認します。

管理元に登録した未開始の予定も延期する場合は、担当役員が同じ裁定に実施回 ID と延期前の世代を記載します。主催者は裁定 ID を指定して `ChangeRunLifecycle` の `POSTPONE` を送ってください。予定の状態が `POSTPONED` に変わったら、新しい世代と改訂後の予定表を照合します。

参加登録後に未開始の予定を取り消すときは、担当役員が対象の実施回、通知先、会場の返却対象を同じ裁定に記載します。主催者は裁定 ID と実施回 ID を指定して `ChangeRunLifecycle` の `CANCEL` を送ってください。管理元の予定が `CANCELLED` に変わったら、担当役員は各室の返却を依頼し、登録者への通知の受領と名簿原本の保管を確認します。複数の予定を取り消す場合は、同じ裁定に対象の実施回をすべて記載し、主催者が実施回ごとに `CANCEL` を送ります。途中で中断した場合は、裁定の適用状況で残りの実施回 ID を確認してください。

### 会議室の返却を確認する

会議室の予約を取り消すときは、予定変更の手続に会場の返却条項と署名用公開鍵の指紋を登録します。受付担当者は会場が署名した予約原本を案件に添付し、担当役員は原本にある各室を裁定の返却対象に指定してください。

予約原本は `OfficeHallBooking` です。各室の `officeHallReturn` に予約原本の `bookingDigest` と対象の `resourceId` を指定します。取り消しが必要な実施回をすべて処理した後、対象の部屋に対応する `effectId` を確認します。

担当役員は次のコマンドで各室の返却依頼を取得し、会場の予約担当者に渡します。

```sh
node packages/saika-node/src/schedule-desk.mjs hall-return --enrollment official.json --decision DECISION_ID --effect EFFECT_ID
```

予約担当者が部屋を解放したら、同じ依頼を記載した署名済み返却票を受け取ってください。別室の票を添付すると、その部屋の返却は未確認のままです。全室の返却票と必要な通知の受領をそろえてから案件を閉じます。

返却票は `OfficeHallReleased` です。[会場の登録・署名形式](../../saika-node/README.md#file-an-organizers-proposed-timetable-change)に従い、依頼内容と解放時刻を照合します。

開催予定に登録した入力元の原本を照合する手順は、[収集計画と到着した原本](./ARCHIVE.md#収集計画と到着した原本)を参照してください。
