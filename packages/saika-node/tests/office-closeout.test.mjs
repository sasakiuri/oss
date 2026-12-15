// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';

import { signOfficeCloseout, verifyOfficeCloseout } from '../src/office-closeout.mjs';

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
