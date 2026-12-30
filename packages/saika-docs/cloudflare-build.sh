#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Workers Builds runs this from packages/saika-docs in a fresh checkout.
set -eu

if [ "${WORKERS_CI_BRANCH-1.x}" != '1.x' ]; then
  echo 'Only 1.x may publish Saika Docs.' >&2
  exit 1
fi
node --input-type=module <<'NODE'
const site = URL.parse(process.env.NEXT_PUBLIC_SITE_URL);
if (site?.protocol !== 'https:' || site.origin !== process.env.NEXT_PUBLIC_SITE_URL) {
  throw new Error('Set NEXT_PUBLIC_SITE_URL to the public HTTPS origin without a trailing slash');
}
NODE

export NEXT_PUBLIC_BASE_PATH='' NEXT_PUBLIC_APP_ENV=production NEXT_TELEMETRY_DISABLED=1
# Use the monorepo lockfile without running the Electron install hook.
(
  cd ../..
  npm ci --workspace=@sasakiuri/saika-docs --include=dev --ignore-scripts --no-audit --no-fund
)
npm run build:static
npm run test:static
npm run artifact:verify

# Workers redirects /404.html by default. The offline cache rejects redirects
# and requires the exact bytes of the original export.
cmp out/404.html out/404/index.html
test ! -e out/_redirects
# Never mix stale assets into a new deployment or modify the sealed export.
stage=dist/cloudflare
test ! -L dist
mkdir -p dist
mkdir "$stage"
cp -R out/. "$stage/"
printf '/404.html /404/ 200\n' > "$stage/_redirects"
mkdir "$stage/licenses"
cp LICENSE "$stage/licenses/Apache-2.0.txt"
cp assets/fonts/OFL.txt "$stage/licenses/NotoSansJP-OFL.txt"
cp THIRD-PARTY-LICENSES.txt "$stage/licenses/"
