// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const runtime = (file) => readFile(new URL('../load/runtime/' + file, import.meta.url), 'utf8');

test('the isolated load test pins the compiler and checksums of the reviewed k6 dependency set', async () => {
  const [recipe, modules, sums] = await Promise.all(['Dockerfile', 'go.mod', 'go.sum'].map(runtime));
  assert.match(recipe, /^FROM golang:1\.27\.5-alpine@sha256:[a-f0-9]{64} AS compiler$/m);
  assert.match(recipe, /GOTOOLCHAIN=local/);
  assert.match(recipe, /-mod=readonly .*go\.k6\.io\/k6\/v2 && go mod verify/);
  assert.match(modules, /^go 1\.27\.5$/m);
  assert.doesNotMatch(modules, /^\s*(?:replace|exclude|toolchain)\s/m);
  const checked = sums.split(/\r?\n/).filter((entry) => / h1:[A-Za-z0-9+/]{43}=$/.test(entry));
  for (const dependency of [
    'go.k6.io/k6/v2 v2.4.0',
    'golang.org/x/net v0.64.0',
    'golang.org/x/crypto v0.60.0',
    'github.com/klauspost/compress v1.20.4',
    'go.opentelemetry.io/otel v1.47.0',
    'go.opentelemetry.io/otel/sdk v1.47.0',
    'go.opentelemetry.io/otel/trace v1.47.0',
  ]) {
    assert.ok(
      modules.split(/\r?\n/).some((line) => line.trim() === dependency),
      dependency,
    );
    for (const suffix of ['', '/go.mod']) {
      assert.ok(
        checked.some((line) => line.startsWith(dependency + suffix + ' h1:')),
        dependency + suffix,
      );
    }
  }
});

test('the k6 build excludes the workspace and copies only public roots and the executable into the runtime', async () => {
  assert.deepEqual((await runtime('.dockerignore')).trim().split(/\r?\n/), ['*', '!go.mod', '!go.sum', '!Dockerfile']);
  const [, image] = (await runtime('Dockerfile')).split(/^FROM scratch\r?$/m);
  assert.deepEqual(image.trim().split(/\r?\n/), [
    'COPY --from=compiler /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt',
    'COPY --from=compiler /bin/k6 /usr/bin/k6',
    'USER 12345:12345',
    'ENTRYPOINT ["/usr/bin/k6"]',
  ]);
});
