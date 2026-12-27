---
description: Node の登録権限と任命の違い、承認記録、規則の採用と改訂、選手の兼務の確認、委任状と任命終了時の手順を説明します。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 大会規則の採用・役員の任命と委任

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

[担当者の登録](./ENROLLMENT.md)を済ませたら、各役員の任命と適用する規則を照合します。審理を開く場合は、台帳を管理する `nodeId` と `ownerEpoch` を事前に設定し、再起動時も同じ値を使います。

| 確認するもの       | 用途                                                                |
| ------------------ | ------------------------------------------------------------------- |
| 接続用の権限       | アカウントで呼び出せる操作と、照会できる範囲を決める                |
| 任命               | 役員本人、対象、期間、担当できる操作 `eligibleFunctions` を記録する |
| 個別の承認         | 登録する内容と、権限者や資料を照合した記録を結び付ける              |
| 大会で採用した規則 | 適用する手続、権限の範囲、規則文書と計算資料の版を特定する          |

## 登録担当者が承認内容を照合する

`authority-registrar` で[コマンドを送る](./ENROLLMENT.md#接続先と操作の可否を確認する)前に、管理者は `node.json` の `authorityApprovals` に承認記録のファイルを指定します。ファイルの中身は非公開の JSON 配列です。登録要求ごとに読み取られます。

| 共通項目                               | 照合する内容                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------ |
| `workspaceId`、`meetId`、`principalId` | 作業領域、大会、登録するアカウント                                                         |
| `operation`、`payloadDigest`           | 操作名と、承認を受けた `payload` の内容                                                    |
| `validFrom`、`validUntil`              | UTC の有効期間。開始を含み、終了を含まない。取り消し済みは無効                             |
| `authorityId`、`verifiedByPersonId`    | 権限を持つ主体と、確認した本人                                                             |
| `verificationMethod`、`evidenceRefs`   | 確認方法（2,000 文字まで）と根拠資料（1〜64 件）。同じアカウント、対象範囲で資料を保存する |

`payloadDigest` は `payload` だけを通信仕様の正規形にしたバイト列から計算します。`src/procedure-validation.mjs` の `authorityPayloadDigest` が返す `sha256:` 付きの値を使います。

一致する有効な承認が 0 件または複数なら、`LOCAL_APPROVAL_REQUIRED` で止まります。承認済みの内容と送信内容の違い、アカウント、重複、期限を確認します。操作ごとの追加項目は[登録と承認の仕様](../../saika-node/README.md#register-an-appointment-or-draft-procedure-bundle)も参照してください。

## 任命と役員の担当範囲を登録する

`RegisterOfficialAppointment` の対象に任命 ID を指定します。承認記録に資格の根拠 `qualificationEvidenceRefs` と、兼務などの確認に使った `compatibilityEvidenceRefs` を含めます。`appointingAuthorityId` は承認記録の `authorityId` とそろえます。

審理の担当者は `procedure-official` で本人の `personId` と担当する `caseIds` を登録します。[Director の審理端末](../director/RECEIPTS.md#受付端末と審理端末を準備する)にも同じ本人の ID を設定します。

### 選手を別種目の事務に任命する

大会が採用した国内規程に基づき、選手を別種目の事務に任命する場合は、該当する条項と本人の全出場種目を確認します。受付用 Node に本人の出場記録を保存してください。記録には大会 ID、本人の ID、名簿の基準日時、すべての出場種目の ID を記載します。任命の承認記録には採用規程の改訂番号と条項、出場記録のダイジェストを指定します。本人の出場種目を含む任命や、大会全体を担当する任命は登録できません。

出場記録の項目は `meetId`、`personId`、UTC の `asOf` と `enteredEventIds` です。大会全体を範囲として保存し、`compatibilityEvidenceRefs` で `SOURCE_SNAPSHOT` として参照します。

承認記録の `domesticAthleteReview` に、採用した国内規程の `manifestId`、`manifestRevision` と該当する `ruleRef` を指定します。出場記録は `entrySnapshotDigest` で指定します。

登録した担当者は任命 ID と世代を指定して当時の確認者、担当種目、規程と出場記録を照合できます。出場種目や適用規程が変わった場合は任命を再審査し、必要に応じて終了または再任を記録してください。

`GET /api/v3/resources/appointments/{id}/athlete-review?revision={generation}` で任命終了後も当時の確認を照会できます。

## 大会の規則と手続を採用する

1. `RegisterAuthorityPolicy` で権限に関する規則を、`RegisterProcedureBundle` で手続を登録する。どちらも登録時の `activation` は `UNVERIFIED`。
2. 採用する条項、規則文書の発行年・版と適用範囲、採用の証拠、計算資料を照合する。手続と権限に関する規則の版を固定する。
3. 確認する役員ごとに `verifierAttestations` を作り、任命 ID、本人の ID、任命の世代と根拠資料を指定する。任命は対象範囲と `ConfirmRuleManifest` を含む必要がある。
4. `ConfirmRuleManifest` で採用する。`expectedManifestRevision` に直前の版（初回は `"0"`）、`manifest.revision` には次の版を指定する。

`MANIFEST_VERSION_CONFLICT` では対象 ID と現在の版を確認します。別の担当者が手続を改訂しても、その版を採用するまで大会は指定済みの版を参照します。

### 規則の変更が審理に及ぼす影響

採用済みの規則を変更するときは、確認を担当する役員が、改訂によって審議中の案件や既存の裁定が受ける影響を記録します。登録担当者は、現行版と改訂案のダイジェスト、役員の所見、根拠資料の参照を`verifierAttestations` の `ruleChangeReview` に記入してください。審査後に案を変更した場合は、変更後の案について影響を確認してください。

`previousManifestDigest` と `proposedManifestDigest` はそれぞれの規則一式（`manifest`）から計算します。確認者の `evidenceRefs` に含まれる資料を `evidenceRef` に指定し、`impact` に影響を記載します。

## 委任と再委任

事務の委任を登録する担当者は、委任状と大会で採用した規則の条項を照合します。受付用 Node の `RecordDelegation` には双方の任命 ID、対象業務、期限、根拠資料を指定します。承認記録には双方の任命世代、対象範囲、開始日時、再委任の可否を記入してください。再委任には、再委任を認めた元の委任状の ID と、新しい委任状が必要です。根拠を確認できない場合は、任命主体に正式な任命を求めてください。

委任状の ID をコマンドの対象とします。承認記録では `delegationTerms` に委任元の本人、双方の世代と採用規程の版も指定します。直接の任命に基づく場合は `sourceDelegationId` に `null` を使います。

再委任は元の範囲・期間・担当業務内で、元の委任状の `mayRedelegate` が認めた場合に限ります。委任先の役員は自分のアカウントと任命を使います。`GET /api/v3/resources/delegations/{id}` で委任状を照合できます。

委任元の任命が終了した後に新しい議事録を登録するには、有効な任命または委任が必要です。登録済みの委任状と議事録は、それぞれの記録を閲覧できるアカウントで引き続き確認できます。

## 任命を終了する

`EndOfficialAppointment` で `expectedGeneration` に現在の世代、`effectiveAt` に効力の発生日時、`reason` に理由を指定し、資料を添えます。終了時に世代が 1 つ進み、元の任期と終了の記録が残ります。`APPOINTMENT_GENERATION_STALE` の場合は最新の世代を確認してください。

裁定後に決定者の資格を疑う資料が届いたら、元の裁定 ID、決定者の任命 ID、発行時の任命世代を確認します。大会の手続に従い、再審査の申出を別の案件に登録して根拠資料を添付してください。任命主体が任期の終了を決めた場合は、登録担当者が終了の理由と効力の発生日時を記録します。再審査の担当役員は両方の案件を関連付け、元の裁定の対象範囲や通知記録を確認できます。

登録担当者は `appointments`、`authority-policies`、`procedure-bundles`、`rules` の各一覧で、自分が登録した現在の版を確認できます。過去の記録は各 ID の URL に `?revision=版` を付けて照会します。
