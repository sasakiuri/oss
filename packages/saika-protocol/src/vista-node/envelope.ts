// SPDX-License-Identifier: Apache-2.0
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

import { VistaPairingSecretSchema } from '../Vista';

const AAD = Buffer.from('saika-vista/v1');

export function keyFor(secret: string): Buffer {
  if (!VistaPairingSecretSchema.safeParse(secret).success) throw new Error('Invalid Vista pairing secret');
  return createHash('sha256').update(AAD).update(secret).digest();
}

// Always finalize before using the output. GCM normally emits all bytes in update().
function finalizedBytes(data: Buffer, final: Buffer): Buffer {
  return final.length === 0 ? data : Buffer.concat([data, final]);
}

export function encrypt(key: Buffer, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const ciphertext = finalizedBytes(cipher.update(JSON.stringify(value), 'utf8'), cipher.final());
  // All three fields are Base64. None can contain a JSON quote, backslash or control character.
  const nonce = iv.toString('base64');
  const tag = cipher.getAuthTag().toString('base64');
  const data = ciphertext.toString('base64');
  return `{"iv":"${nonce}","tag":"${tag}","data":"${data}"}`;
}

export function decrypt(key: Buffer, input: string): Record<string, unknown> {
  const envelope = JSON.parse(input) as Record<string, unknown>;
  if (typeof envelope.iv !== 'string' || typeof envelope.tag !== 'string' || typeof envelope.data !== 'string')
    throw new Error('Invalid envelope');
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid envelope');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);
  const value: unknown = JSON.parse(
    finalizedBytes(decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()).toString('utf8'),
  );
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid envelope');
  return value as Record<string, unknown>;
}
