// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import test from 'node:test';

import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { checkOfficeHallRelease, hallReleaseOrder } from '../src/records/procedures/office-hall-return.mjs';

import { looseBits } from './support/signature-text.mjs';

test('a hall release requires the booked room, issued order, enrolled custodian and an observed handback', () => {
  const digest = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const custodian = generateKeyPairSync('ed25519');
  const keyBytes = (key) => key.publicKey.export({ type: 'spki', format: 'der' });
  const rule = { custodianKeyDigest: digest(keyBytes(custodian)) };
  const workspaceId = randomUUID();
  const decision = {
    decisionId: randomUUID(),
    decisionRevision: '1',
    proposal: { scope: { meetId: randomUUID() } },
    issuedAt: { recordedAt: '2026-12-01T08:00:00.000Z' },
  };
  const effect = {
    effectId: randomUUID(),
    payload: { officeHallReturn: { bookingDigest: digest('Reservation'), resourceId: randomUUID() } },
  };
  const order = hallReleaseOrder(workspaceId, decision, effect);
  const fact = { kind: 'OFFICE_HALL_RELEASED', order, releasedAt: '2026-12-01T08:15:00.000Z' };
  const submit = (value, key = custodian, text = (/** @type {string} */ signature) => signature) => {
    const bytes = Buffer.from(
      JSON.stringify({
        value,
        publicKey: keyBytes(key).toString('base64url'),
        signature: text(
          sign(null, canonicalizeWireJson(Buffer.from(JSON.stringify(value))), key.privateKey).toString('base64url'),
        ),
      }),
    );
    const ref = { kind: 'DOCUMENT', digest: digest(bytes) };
    const receipt = { evidenceRefs: [ref], manualReconciliation: { observedAt: '2026-12-01T08:30:00.000Z' } };
    return checkOfficeHallRelease(workspaceId, decision, effect, rule, receipt, () => ({
      size: bytes.byteLength,
      chunks: [bytes],
    }));
  };
  submit(fact);
  for (const field of [
    'workspaceId',
    'meetId',
    'decisionId',
    'effectId',
    'resourceId',
    'decisionRevision',
    'bookingDigest',
  ]) {
    const value =
      field === 'decisionRevision' ? '2' : field === 'bookingDigest' ? digest('Another reservation') : randomUUID();
    assert.throws(() => submit({ ...fact, order: { ...order, [field]: value } }), {
      code: 'OFFICE_HALL_RELEASE_RECEIPT_REQUIRED',
    });
  }
  assert.throws(() => submit(fact, generateKeyPairSync('ed25519')), { code: 'OFFICE_HALL_RELEASE_RECEIPT_REQUIRED' });
  // The custodian's signature is read exactly: another text of the same signature is no signature.
  for (const text of [(signature) => signature + '==', looseBits])
    assert.throws(() => submit(fact, custodian, text), { code: 'OFFICE_HALL_RELEASE_RECEIPT_REQUIRED' });
  for (const releasedAt of ['2026-12-01T07:59:59.999Z', '2026-12-01T08:30:00.001Z', '2026-12-01T08:30:00.0001Z'])
    assert.throws(() => submit({ ...fact, releasedAt }), { code: 'OFFICE_HALL_RELEASE_RECEIPT_REQUIRED' });
});
