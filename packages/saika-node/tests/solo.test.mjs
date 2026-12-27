// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { startSolo } from '../src/app/solo.mjs';

import { testDirectory } from './support/work-dir.mjs';

test('personal delivery keeps out-of-order samples, duplicate and refusal receipts across restarts', (t) => {
  const base = testDirectory(t, 'personal');
  const dir = join(base, 'personal');
  const script = fileURLToPath(new URL('../src/solo.mjs', import.meta.url));
  const cli = (action, ...args) =>
    JSON.parse(execFileSync(process.execPath, [script, action, dir, ...args], { encoding: 'utf8', stdio: 'pipe' }));
  const { configuration, device } = cli('init', '--person', 'Athlete', '--device', 'Simulator');
  const config = JSON.parse(readFileSync(configuration, 'utf8'));
  writeFileSync(configuration, '{"meetId":"another-meet",' + JSON.stringify(config).slice(1));
  assert.throws(() => cli('history'), /unique property names/);
  writeFileSync(configuration, JSON.stringify(config));
  const drain = () => startSolo(config, configuration).close();
  const sample = (sequence, value) =>
    JSON.stringify({ format: 'saika.solo.simulator.v1', ...device, sequence, eventId: randomUUID(), value });
  const submit = (bytes) => {
    const file = join(base, 'sample.json');
    writeFileSync(file, bytes);
    const { receiptId, outcome } = cli('submit', file);
    assert.equal(outcome, 'QUEUED');
    drain();
    const receipt = cli('receipt', receiptId);
    assert.equal(receipt.id, receiptId);
    assert.equal(receipt.digest, 'sha256:' + createHash('sha256').update(bytes).digest('hex'));
    return receipt;
  };
  const second = sample('2', 98);
  const saved = submit(second);
  assert.equal(saved.outcome, 'SAVED');
  assert.equal(saved.event, JSON.parse(second).eventId);
  assert.deepEqual(cli('history').history, []);
  assert.equal(submit(second).outcome, 'DUPLICATE');
  assert.equal(submit(sample('2', 97)).outcome, 'SIMULATOR_SEQUENCE_CONFLICT');
  assert.equal(submit('{').outcome, 'INVALID_SOLO_SAMPLE');
  assert.equal(submit(sample('1', 99)).outcome, 'SAVED');
  assert.deepEqual(
    cli('history').history.map(({ record }) => [record.captureSeq, record.data.value]),
    [
      ['1', 99],
      ['2', 98],
    ],
  );
});
