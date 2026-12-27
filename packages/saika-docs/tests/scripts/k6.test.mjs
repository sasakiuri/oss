// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfiguration, loadTestImage } from '../../scripts/k6.mjs';

const targeted = {
  DOCS_LOAD_BASE_URL: 'https://preview.example.test/manuals/',
  DOCS_LOAD_RATE: '2',
  DOCS_LOAD_DURATION: '30s',
  DOCS_LOAD_VUS: '3',
  DOCS_LOAD_P95_MS: '500',
};

test('pins k6 by digest with the network and compression fixes from 1.8.3', () => {
  const release = /^grafana\/k6:1\.(\d+)\.(\d+)@sha256:[a-f0-9]{64}$/.exec(loadTestImage);
  assert.ok(release);
  const [, minor, patch] = release.map(Number);
  assert.ok(minor > 8 || (minor === 8 && patch >= 3));
});

test('smoke uses a bounded local scenario even when a remote target is in the environment', () => {
  const configuration = loadConfiguration('smoke', targeted);
  assert.equal(configuration.baseUrl, undefined);
  assert.deepEqual(configuration.options.scenarios.smoke, {
    executor: 'shared-iterations',
    vus: 1,
    iterations: 5,
    maxDuration: '1m',
  });
  assert.equal(configuration.options.thresholds['http_req_duration{name:search-index}'], undefined);
});

test('load requires an explicit target, workload and latency budget', () => {
  for (const key of Object.keys(targeted)) {
    const env = { ...targeted };
    delete env[key];
    assert.throws(() => loadConfiguration('load', env), new RegExp(key));
  }
  const configuration = loadConfiguration('load', targeted);
  assert.equal(configuration.baseUrl, 'https://preview.example.test/manuals');
  assert.equal(configuration.options.scenarios.load.rate, 2);
  assert.deepEqual(configuration.options.thresholds['http_req_duration{name:search-index}'], ['p(95)<500']);
  assert.deepEqual(configuration.options.thresholds.dropped_iterations, ['count==0']);
  assert.equal(configuration.options.maxRedirects, 0);
});

test('load rejects malformed targets and non-positive or fractional workloads', () => {
  for (const url of ['file:///tmp/docs', 'https://user:secret@example.test', 'https://example.test/?page=1'])
    assert.throws(() => loadConfiguration('load', { ...targeted, DOCS_LOAD_BASE_URL: url }), /HTTP\(S\) URL/);
  for (const key of ['DOCS_LOAD_RATE', 'DOCS_LOAD_VUS', 'DOCS_LOAD_P95_MS'])
    for (const value of ['0', '-1', '1.5', 'invalid'])
      assert.throws(() => loadConfiguration('load', { ...targeted, [key]: value }), /positive integer/);
});

test('preview Basic authentication uses the existing environment contract', () => {
  assert.throws(() => loadConfiguration('smoke', { DOCS_PREVIEW_AUTH: '1' }), /PREVIEW_AUTH_USER/);
  const configuration = loadConfiguration('smoke', {
    DOCS_PREVIEW_AUTH: '1',
    PREVIEW_AUTH_USER: 'preview-test',
    PREVIEW_AUTH_PASSWORD: 'test-only-password',
  });
  assert.equal(
    configuration.authorization,
    `Basic ${Buffer.from('preview-test:test-only-password').toString('base64')}`,
  );
});

test('sends usable preview credentials only to HTTPS or loopback targets', () => {
  const auth = { ...targeted, DOCS_PREVIEW_AUTH: '1', PREVIEW_AUTH_USER: 'preview', PREVIEW_AUTH_PASSWORD: 'fixture' };
  for (const url of ['http://preview.example.test', 'http://localhost.example.test']) {
    assert.throws(() => loadConfiguration('load', { ...auth, DOCS_LOAD_BASE_URL: url }), /HTTPS/);
  }
  for (const url of ['http://127.0.0.1:5100', 'http://[::1]:5100', targeted.DOCS_LOAD_BASE_URL]) {
    assert.match(loadConfiguration('load', { ...auth, DOCS_LOAD_BASE_URL: url }).authorization, /^Basic /);
  }
  for (const value of [' ', 'name:extra', 'name\n']) {
    assert.throws(() => loadConfiguration('load', { ...auth, PREVIEW_AUTH_USER: value }), /PREVIEW_AUTH_USER/);
  }
  assert.throws(() => loadConfiguration('smoke', { ...auth, PREVIEW_AUTH_PASSWORD: '\t' }), /PREVIEW_AUTH_PASSWORD/);
});
