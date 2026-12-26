// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The records custodian's signed closeout statement of an office archive (office-closeout.mjs), which a meet closure
// verifies.
import { canonicalWireValue } from '@sasakiuri/saika-protocol/v3/json';

import { decodeSignature, encodeSignature, verifySignature } from '../evidence/signed-statement.mjs';

function signingBytes(statement) {
  return canonicalWireValue({ domain: 'saika.office.archive-closeout.v1', statement });
}

export function signOfficeCloseout(statement, key) {
  if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519')
    throw new Error('Use the records custodian’s Ed25519 signing key.');
  return { statement, signature: encodeSignature(signingBytes(statement), key, 'base64url') };
}

export function verifyOfficeCloseout(signed, statement, key) {
  const { signature } = signed;
  const expectedBytes = signingBytes(statement);
  if (
    key.type !== 'public' ||
    key.asymmetricKeyType !== 'ed25519' ||
    typeof signature !== 'string' ||
    Object.keys(signed).some((key) => !['signature', 'statement'].includes(key)) ||
    !Buffer.from(expectedBytes).equals(signingBytes(signed.statement))
  )
    throw new Error('The signed statement does not match the supplied archive or custodian key.');
  if (!verifySignature(expectedBytes, key, decodeSignature(signature, 'base64url', 'exact')))
    throw new Error('The records custodian signature could not be verified.');
  return true;
}
