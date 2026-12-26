// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';

import { canonicalWireValue } from '@sasakiuri/saika-protocol/v3/json';

import { signOfficeCloseout, verifyOfficeCloseout } from '../src/records/office/office-closeout-statement.mjs';

import { looseBits } from './support/signature-text.mjs';

test('a signed records closeout must match the retained archive and the separately trusted custodian key', () => {
  const key = generateKeyPairSync('ed25519');
  const other = generateKeyPairSync('ed25519');
  const cut = { format: 'saika-office-closeout-v1', archiveSha256: 'a'.repeat(64), cases: { pending: 2 } };
  const signed = signOfficeCloseout(cut, key.privateKey);
  assert.equal(verifyOfficeCloseout(signed, cut, key.publicKey), true);
  assert.throws(() => verifyOfficeCloseout(signed, { ...cut, archiveSha256: 'b'.repeat(64) }, key.publicKey));
  assert.throws(() => verifyOfficeCloseout(signed, cut, other.publicKey));
  assert.throws(() => verifyOfficeCloseout({ ...signed, closed: true }, cut, key.publicKey));
  const substituted = { ...cut, cases: { pending: 0 } };
  assert.throws(() => verifyOfficeCloseout({ ...signed, statement: substituted }, substituted, key.publicKey));
});

test('a closeout signature is base64url over the domain-framed statement and is read exactly', () => {
  const key = generateKeyPairSync('ed25519');
  const statement = { format: 'saika-office-closeout-v1', archiveSha256: 'c'.repeat(64) };
  const framed = canonicalWireValue({ domain: 'saika.office.archive-closeout.v1', statement });
  const signature = sign(null, framed, key.privateKey).toString('base64url');
  assert.deepEqual(signOfficeCloseout(statement, key.privateKey), { statement, signature });
  assert.equal(verifyOfficeCloseout({ statement, signature }, statement, key.publicKey), true);
  for (const text of [signature + '==', looseBits(signature), Buffer.from(signature, 'base64url').toString('base64')])
    assert.throws(
      () => verifyOfficeCloseout({ statement, signature: text }, statement, key.publicKey),
      /custodian signature could not be verified/,
    );
});
