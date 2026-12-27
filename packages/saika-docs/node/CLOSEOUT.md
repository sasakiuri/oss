---
description: Node の受付を締め、バックアップと原本を引き渡し、現場台帳・未解決案件と合わせて大会終結を記録する手順です。
---

<!-- SPDX-License-Identifier: Apache-2.0 -->

# 事務局の引き継ぎと大会の終結

[マニュアルの入口](../README.md) / [文書一覧](../INDEX.md)

日々の引き継ぎでは、いつの台帳とどの原本を渡したかを照合します。大会を終結する場合はさらに、現場の最終台帳、残った案件の処置、保管担当者の任命と承認が必要です。終結後も未解決の案件はそれぞれの状態を保ちます。[役員報告の提出と受領](./REPORTS.md)も確認してください。

## 受付を締める前の確認

1. 紙の原票も含めて受付番号を照合する。[会場ごとの受領位置](./VENUES.md#同期の進み具合を確認する)を確認し、送信先や未受領件数が不明な場合は台帳を調べる。
2. 現場から機材の使用と返却の記録を受け取る。大会を終結する場合は[最終台帳と処置の記録](#大会を終結するための原本)を先に登録する。
3. [バックアップを作成・検証](./BACKUP.md#作成して控えと照合する)し、`file.sha256` を別の場所に控える。

## 集計表を渡す

保管担当者が Ed25519 秘密鍵で署名し、引き継ぐ側は別経路で照合した公開鍵と台帳のハッシュで検証します。`ARCHIVE` はバックアップのディレクトリ、`LEDGER_SHA256` は `file.sha256` の値です。署名には新しい出力先を使い、末尾の改行も含めてファイルをそのまま保管します。

```sh
node packages/saika-node/src/office-closeout.mjs sign --archive ARCHIVE --sha256 LEDGER_SHA256 --key CUSTODIAN_PRIVATE.pem > office-closeout.json
node packages/saika-node/src/office-closeout.mjs verify --archive ARCHIVE --sha256 LEDGER_SHA256 --key CUSTODIAN_PUBLIC.pem --statement office-closeout.json
```

`verify` は集計表を再計算して署名と照合します。`verified` が `true` であることを確認します。解決済みの案件と要確認の案件、会場別の未受領件数、提出中と失敗したファイル、保全指示の件数を確認します。現場台帳を指定しない場合は `SEPARATE_FIELD_RECORD_REQUIRED` と表示されます。

受付を別の会場へ移すときは、引き継ぎ書に記載された電子資料を集めてください。保管担当者は各ファイルを `--original ファイル名` で指定して集計表に署名します。移転先の担当者も、受け取ったファイルを同じ引数で指定して署名を照合してください。渡した資料が欠けていたり、内容が変わっていたりすると照合に失敗します。

## 大会を終結するための原本

### 現場の最終台帳

`saika-field-closeout-v1` 形式の最終台帳を大会全体の範囲で登録します。作業領域、大会の ID と、次の対応表を含めます。各原本を先に登録し、対応表には原本のダイジェストを記録します。

| 項目       | キー                                | 原本                                               |
| ---------- | ----------------------------------- | -------------------------------------------------- |
| `runs`     | 実施 ID                             | 最後の `RunRecord`。`ENDED` 以外を確認する         |
| `claims`   | 使用権の ID                         | 最後の `ResourceClaim`。返却や資料の不足を確認する |
| `evidence` | 使用権の記録が参照する適用証拠の ID | 返却などを裏付ける文書                             |

現場担当者から別に受け取った最終台帳のダイジェストを、署名と検証の両方で `--field-register sha256:HEX` として指定します。集計表で終了・返却が未確認の記録番号を確認し、資料の網羅性と現場の状況は担当者に照会してください。

### 未解決案件の処置

大会を閉じる前に、保管担当者は未解決の案件ごとに担当者、残務、判断の根拠、通知の証跡を確かめます。引き継ぐ案件には、次の作業と引き継ぎ先の受領記録も必要です。担当機関が手続の打ち切りを決めた案件には、決定書と通知記録を添えます。

登録済みの引き継ぎの紹介 ID を使うか、現在の案件 ID、版、ダイジェストに対して `FiledMeetDisposition` を提出します。後者は返されたアップロード ID を使います。各案件の根拠資料もその案件の範囲で登録します。

`disposition-ids.json` は処置の ID を並べた JSON 配列です。未解決の案件ごとに重複なく 1 件、最大 1,000 件を指定します。すべて解決済みなら `[]` を使います。

## 終結を記録する

1. [権限を登録した担当者](./ENROLLMENT.md#権限と担当範囲)が `meet-custodian` であり、本人、任命 ID、世代が正しいことを確認する。大会全体で `CloseMeet` を行う任命の根拠資料を登録し、最新のバックアップを取る。
2. [集計表の署名](#集計表を渡す)に `--field-register sha256:HEX --for-meet --dispositions-file disposition-ids.json` を追加する。検証にも `--field-register sha256:HEX --for-meet` を付ける。元の案件は次のコマンドで照会する。

   ```sh
   node packages/saika-node/src/office-closeout.mjs handovers --archive ARCHIVE --sha256 LEDGER_SHA256 --dispositions-file disposition-ids.json
   ```

3. `node.json` の `meetCloseout` で、`archiveDirectory` にバックアップ、`statementFile` に署名済みの集計表を指定する。`custodianPublicKeyFile` には保管担当者の公開鍵を指定する。署名時に追加した原本は `originalFiles` に列挙する。
4. 大会 ID を対象に `CloseMeet` を提出する。承認には同じ要求内容、任命の根拠を示す `evidenceRefs`、別に保管した `archiveDigest` と `fieldRegisterDigest` が必要。どちらのダイジェストも `sha256:HEX` 形式を使う。

| `payload` の項目           | 指定する値                      |
| -------------------------- | ------------------------------- |
| `meetId`                   | 要求の `targetId` と同じ大会 ID |
| `authorityEvidenceId`      | 任命の根拠資料のアップロード ID |
| `closeoutManifestDigest`   | 署名済みファイル全体の SHA-256  |
| `unresolvedDispositionIds` | 署名時と同じ処置 ID の一覧      |

`meet-closures` で対象時点、保管担当者、バックアップと現場台帳のダイジェストを確認します。応答を受け取れなかった場合は同じコマンド ID と内容で照会します。署名後に記録が増えた場合はバックアップを取り直し、署名と承認をやり直します。
