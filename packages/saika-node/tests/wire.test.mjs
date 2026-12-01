// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import operations from '@sasakiuri/saika-protocol/v3/contracts/operation-registry.json' with { type: 'json' };
import { readCommand, resourceRef, validateRecord } from '../src/wire.mjs';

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

test('counter bounds follow schema references, preserving opaque string values', () => {
  assert.equal(validateRecord('Counter', '9223372036854775807'), '9223372036854775807');
  const original = fixtures.find((f) => f.operation === 'BeginBlobUpload').value;
  assert.throws(() =>
    readCommand(
      Buffer.from(
        JSON.stringify({ ...original, payload: { ...original.payload, expectedSize: '9223372036854775808' } }),
      ),
    ),
  );
});
