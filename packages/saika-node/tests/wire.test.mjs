// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import operations from '@sasakiuri/saika-protocol/v3/contracts/operation-registry.json' with { type: 'json' };

import { readCommand, resourceRef, validateRecord } from '../src/wire.mjs';

test('filed selection papers can distinguish a scheduled run from its round', () => {
  const { workspaceId: scopeId, commandId: roundId, targetId: runId } = fixtures[0].value;
  const digest = 'sha256:' + '0'.repeat(64);
  const list = {
    publicationId: scopeId,
    scopeId,
    documentDigest: digest,
    entryIds: [],
    nextRound: { roundId, runId, openingScores: [] },
  };
  const status = {
    scopeId,
    roundId,
    runId,
    reportedByRef: scopeId,
    observedAt: '2026-11-13T00:00:00Z',
    state: 'NOT_STARTED',
    withdrawalDigest: digest,
  };
  assert.deepEqual(validateRecord('FiledSelectionList', list), list);
  assert.deepEqual(validateRecord('FiledSelectionRoundStatus', status), status);
  assert.throws(
    () => validateRecord('FiledSelectionList', { ...list, nextRound: { ...list.nextRound, runId: 'unknown' } }),
    { code: 'INVALID_RECORD' },
  );
});

test('every declared command has a closed, discriminated input shape', () => {
  assert.deepEqual(fixtures.map((f) => f.operation).sort(), Object.keys(operations).sort());
  for (const { value, operation } of fixtures) {
    assert.equal(readCommand(Buffer.from(JSON.stringify(value))).operation, operation);
    assert.throws(() => readCommand(Buffer.from(JSON.stringify({ ...value, extra: true }))));
    assert.throws(() =>
      readCommand(Buffer.from(JSON.stringify({ ...value, payload: { ...value.payload, extra: true } }))),
    );
    const { commandId, ...withoutId } = value;
    assert.ok(commandId);
    assert.throws(() => readCommand(Buffer.from(JSON.stringify(withoutId))));
  }
});

test('resource references bind the registered type and local path to the exact resource', () => {
  const id = fixtures[0].value.commandId;
  const ref = resourceRef('cases', id);
  assert.deepEqual(validateRecord('ResourceRef', ref), ref);
  assert.throws(() => validateRecord('ResourceRef', { ...ref, href: '/api/v3/resources/decisions/' + id }));
  assert.throws(() => validateRecord('ResourceRef', { ...ref, schemaId: 'DecisionRecord' }));
  assert.throws(() => validateRecord('ResourceRef', { ...ref, href: 'https://example.com' }));
});

test('counter bounds follow schema references on wire commands and records', () => {
  const max = '9223372036854775807';
  for (const type of ['Counter', 'PositiveCounter']) {
    assert.equal(validateRecord(type, max), max);
    for (const value of ['9223372036854775808', '01', '-1', '1.0', 1])
      assert.throws(() => validateRecord(type, value), { code: 'INVALID_RECORD' });
  }
  assert.equal(validateRecord('Counter', '0'), '0');
  assert.throws(() => validateRecord('PositiveCounter', '0'), { code: 'INVALID_RECORD' });
  const original = fixtures.find((f) => f.operation === 'BeginBlobUpload').value;
  assert.throws(() =>
    readCommand(
      Buffer.from(
        JSON.stringify({ ...original, payload: { ...original.payload, expectedSize: '9223372036854775808' } }),
      ),
    ),
  );
});

test('preserves opaque source cursors while enforcing the typed sequence and order on the same record', () => {
  const id = fixtures[0].value.commandId;
  const data = { cursor: 'vendor:next/page-2', sourceOrder: 'unknown', nested: { captureSeq: '9223372036854775808' } };
  const record = {
    schemaVersion: '3.0',
    workspaceId: id,
    originSourceId: id,
    eventId: id,
    streamId: id,
    captureSeq: '1',
    recordKind: 'OPAQUE_ORIGIN',
    bindingSegmentId: null,
    capturedAt: null,
    sourceOrder: '0',
    payloadSchema: 'test-document',
    data,
    eventDigest: 'sha256:' + '1'.repeat(64),
  };
  assert.deepEqual(validateRecord('CaptureRecord', structuredClone(record)), record);
  for (const change of [
    { captureSeq: '0' },
    { captureSeq: '9223372036854775808' },
    { sourceOrder: data.sourceOrder },
    { sourceOrder: data.nested.captureSeq },
  ])
    assert.throws(() => validateRecord('CaptureRecord', { ...record, ...change }), { code: 'INVALID_RECORD' });
  assert.equal(validateRecord('CaptureRecord', { ...record, sourceOrder: null }).data.cursor, data.cursor);
});
