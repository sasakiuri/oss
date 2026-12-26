// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Other texts of a 64-byte Ed25519 signature that Buffer.from decodes to the same bytes. Signed statements that
// read their signature exactly refuse them; those that read it leniently accept them.
import assert from 'node:assert/strict';

/**
 * The base64 text without its `=` padding.
 * @param {string} text
 */
export function unpadded(text) {
  assert.match(text, /^[A-Za-z0-9+/]{86}==$/);
  return text.slice(0, 86);
}

/**
 * The base64url text with a nonzero unused bit in its last character. It still matches the wire pattern of a
 * signature (86 characters of the base64url alphabet).
 * @param {string} text
 */
export function looseBits(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  assert.match(text, /^[A-Za-z0-9_-]{86}$/);
  return text.slice(0, 85) + alphabet[alphabet.indexOf(text.slice(85)) | 1];
}
