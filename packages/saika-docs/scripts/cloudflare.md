<!-- SPDX-License-Identifier: Apache-2.0 -->

# Saika Docs の Cloudflare 公開設定

[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) で `sasakiuri/oss` の `1.x` に入った更新を公開します。対象はドメイン直下の静的サイトです。Cloudflare は [ビルドスクリプト](../cloudflare-build.sh) の成功後に [Wrangler の設定](../wrangler.jsonc) を使い、`dist/cloudflare/` の中身だけを配信します。GitHub Actions の追加は不要です。

## GitHub との接続

[Cloudflare ダッシュボード](https://dash.cloudflare.com/) の **Workers & Pages** で `saika-docs` が登録済みか確認します。既存の Worker に接続するときは **Settings → Builds**、新規作成には **Create application → GitHub** を使います。GitHub アプリに許可するリポジトリは `sasakiuri/oss` です。別のアプリに使っている既存の許可は維持します。

| 設定項目              | 値                                  |
| --------------------- | ----------------------------------- |
| Worker name           | `saika-docs`                        |
| Production branch     | `1.x`                               |
| Root directory        | `packages/saika-docs`               |
| Build command         | `sh cloudflare-build.sh`            |
| Deploy command        | `npx --yes wrangler@4.177.0 deploy` |
| Enable Preview Builds | オフ                                |

### ビルド変数

**Save and Deploy** を押すと初回の公開が始まります。保存前に対象ブランチを確認し、**Build variables and secrets** で次の値を指定します。

| 変数                      | 値                                                                      |
| ------------------------- | ----------------------------------------------------------------------- |
| `NODE_VERSION`            | `24.16.0`                                                               |
| `SKIP_DEPENDENCY_INSTALL` | `1`                                                                     |
| `NEXT_PUBLIC_SITE_URL`    | 公開先の HTTPS オリジン（例：`https://saika-docs.example.workers.dev`） |

`example` はアカウントのサブドメインに置き換えます。末尾の `/` とパスは付けません。独自ドメインへの変更時は値を更新して再ビルドします。

既定の依存関係のインストールは無効にします。ビルドスクリプトはリポジトリ直下のロックファイルを使い、Electron のインストール処理を省いて Saika Docs の依存関係を用意します。

## 更新と確認

**Settings → Build → Build watch paths** の Include に、次のパスを1件ずつ指定します。既定の `*` を外し、Exclude は空にします。

```text
packages/saika-docs/*
packages/typescript-config/*
package.json
package-lock.json
turbo.json
.npmrc
.nvmrc
```

[監視パスの仕様](https://developers.cloudflare.com/workers/ci-cd/builds/build-watch-paths/) には例外があります。変更ファイルがない場合や、20コミット以上または3,000ファイル以上を一度にプッシュした場合もビルドの対象です。

### 公開後の確認

**Deployments** で対象コミットと公開結果を確認します。ビルド変数に誤りがあれば修正して保存し、対象のビルドを再試行します。

トップページの正規 URL、サイトマップ、RSS に含まれる URL が公開先と一致するか確かめます。

`/404.html` は転送なしで HTTP 200、存在しないパスは HTTP 404 になります。オフライン保存では転送を拒否するため、同じ内容の `/404/` を内部で返すルールを配信用コピーにだけ追加しています。

新しいブラウザープロファイルでサイトを開きます。サービスワーカーによる保存が完了したら通信を切ります。導入ガイドを再読み込みし、「Director バックアップ」を検索して該当の節を開きます。

## 公開せずに検証する

新しい作業用コピーの `packages/saika-docs` で実行します。`npm ci` が依存関係を入れ替えます。既存の配信ファイルが混ざるのを防ぐため、`dist/cloudflare/` がすでにある場合はスクリプトが停止します。

```sh
NEXT_PUBLIC_SITE_URL=https://docs.example.test sh cloudflare-build.sh
npx --yes wrangler@4.177.0 deploy --dry-run
npx --yes wrangler@4.177.0 dev --local
```

静的版にはアプリ内の Basic 認証と動的 API がありません。一般公開できる情報だけを含めてください。
