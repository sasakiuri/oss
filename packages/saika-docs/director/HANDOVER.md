---
description: Ballot desk で申告を関連付け、専門機関の指定、紹介票の保存、原本の照合、引き継ぎの記録と終結を行います。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 案件の関連付けと外部機関への引き継ぎ

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

[Ballot desk に接続](./HEARINGS.md#ballot-desk-に接続する)し、「Manage assigned cases」で担当案件を開きます。各操作には案件ごとの権限と有効な任命が必要です。

## 関連する申告をまとめて確認する

1. 付託済みの案件で「Link cases」を開き、「Relation」で関係を選ぶ。「Related case IDs」にほかの案件 ID を空白、コンマまたは改行で区切って入力する。表示中の案件 ID は自動で加わる。
2. 「Reason」に理由を入力する。「Review operation」で受付番号、申告内容、当事者をすべて照合する。
3. 対象が違えば「Cancel」で戻る。正しければ「Confirm operation」で関連付ける。

| Relation              | 対象                                                              |
| --------------------- | ----------------------------------------------------------------- |
| SAME INCIDENT         | 同じ事象に関する申告                                              |
| RELATED EFFECTS       | 結果や影響に関連のある案件                                        |
| APPEAL OF             | [上訴](./APPEALS.md)から開始し、元の裁定のある案件を 1 件だけ指定 |
| JURISDICTION CONFLICT | 担当機関の権限が競合する案件                                      |

一度の関連付けは表示中の案件を含めて 2〜128 件です。同じ ID を重複して指定しないでください。1 件に関連付けられるほかの案件は計 1,000 件までです。各申告の受付番号、当事者、受付時刻、手続の履歴は個別に残ります。

## 紹介先と根拠を記録する

大会が採用した規則に救済の定めがあっても、ソフトウェアでその手続を扱えない場合は、受付番号、申告の原文、添付資料を保管してください。担当役員は大会が指定した外部の手続に照会し、回答が届くまで判断を保留します。

### 専門機関に照会する

事務局は対象区分の `EXTERNAL_RECORD_ONLY` に、許可された窓口名を `referralAuthorities` で指定します。[大会の規則と手続](../node/AUTHORITY.md#大会の規則と手続を採用する)に含めてください。

1. 「Select referral procedure」で「Adopted external procedure」の窓口名と規則を確認する。規則が改訂された場合は開き直す。
2. 「Record external referral」で「Receiving authority」を選ぶ。「Referral evidence」に資料の種類とダイジェストを 1 行ずつ入力し、理由を記載する。
3. 「Review operation」→「Confirm operation」で紹介を記録する。専門機関への紹介後も申告の受理は未決のまま残る。

### 裁定で紹介する

[委員の採決または個人裁定](./HEARINGS.md)に従う場合、確認済みの裁定が指定した紹介先を使います。次は事務用 Node で 1 件の裁定を同じ案件に適用する手順です。

- 対象と措置はそれぞれ 1 件で、`automaticStay` は `NONE`。`referralOwner` の Node ID と世代を登録し、担当者に `RecordDecisionApplication` を任命する。
- `APPLIED` の記録に裁定の ID と版、提案のダイジェスト、措置 ID と対象 ID、所有者の情報を指定する。`targetSetDigest` は正規化した `affectedTargets` のダイジェスト。
- `applicationRevision` は `"1"`。案件の版は提案時から発行で 1、紹介の反映でもう 1 つ進む。後者を `resultingRevision` に指定する。
- `ConfirmDecisionApplication` の担当者が `application-receipts` の該当 ID を使って [適用を確認](./DECISIONS.md) する。送達と紹介票の発送は別々に記録する。

## 紹介票を保存して資料を送る

「Save referral for」に続く宛先を照合し、`referral-<紹介 ID>.json` を保存します。案件 ID、受付番号、紹介理由、紹介時刻、版と資料の参照を確認します。開いた後で紹介先が変わった場合は、案件を開き直してください。

資料の SHA-256 を紹介票と照合し、紹介票と該当資料を大会が指定した方法で届けます。会場間で[受付台帳を同期](../node/VENUES.md)しても、紹介先に資料は届きません。

相手から資料が返ったら、受付担当者は「Intake details」→「Referenced materials」で `sha256:` を含む値を選び、[受付時の原本と比較](../node/EVIDENCE.md#手元の資料と保存した原本を比べる)します。`MATCH` はバイト単位の一致です。`DIFFERENT_BYTES` なら両方を保管し、違いを担当役員に伝えてください。

## 受領を確認して案件を引き継ぐ

「Close with handover」を開き、次の内容と終結理由を入力します。

| 項目                                        | 入力                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Receiving person's ID / Next action         | 引き受けた人の ID と次の作業                                                                                        |
| Closure                                     | 残る作業がなければ「Closed after referral」。未決の上訴や送達の確認などが残る場合は「Closed with outstanding work」 |
| Outstanding obligations                     | 未了の作業を 1 行 1 件、最大 64 件。すべて完了した場合は空欄                                                        |
| Acceptance evidence / Notification evidence | 受領と通知の証拠をそれぞれ 1〜64 件。両方の欄に `SIGNED_MINUTES` または `NOTICE_PROOF` を 1 件以上含める            |

[資料の種類とダイジェスト](./RECEIPTS.md#根拠資料と受付控え)を 1 行ずつ指定します。紹介後に追加資料が届いたら再確認と紹介を済ませます。「Review operation」で引き継ぎ内容を確認し、「Confirm operation」で確定します。

紹介を記録した人と日時は「Referral record」で確認できます。「Handover evidence」を開くと、案件を閉じた人と日時、受領の証拠、通知の証拠が表示されます。各資料の種類とダイジェストを、窓口が保管する原資料と照合してください。

API では `GET /api/v3/resources/cases/{id}?deskActions=1` で最新の案件の版、送達と適用確認の参照を取得します。版は十進文字列のまま使い、応答が途切れて同じ要求を再送するときは元のコマンド ID を使ってください。

### 閉会後に担当者が替わる場合

大会終了後に未了案件を引き継ぐ場合、管理者は後任者の証明書を登録し、後任者のアカウントに担当案件の権限を付与します。後任者の任命には対象範囲、職務、有効期間を記録してください。前任者の権限を取り消した後、後任者は自分のアカウントで元の受付番号、引き受けた人の ID、残っている作業、受領と通知の証拠を照合します。

前任者の権限を取り消す手順は [担当者の登録と接続確認](../node/ENROLLMENT.md#権限を取り消す) を参照してください。
