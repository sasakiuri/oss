// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { sign, verify } from 'node:crypto';

// Detached Ed25519 signatures over the bytes of a signed statement. Each statement keeps its own frame (domain,
// format or channel), signature encoding, key source and refusal: frames and encodings are stored and exchanged
// formats.
//
// A statement reads its signature text in one of two ways:
// - 'exact': only the canonical text of a 64-byte signature, without padding variants, unused bits or characters
//   of the other base64 alphabet.
// - 'lenient': whatever Buffer.from decodes. These statements have accepted such text since they were issued;
//   reading them exactly would refuse papers that are valid today.

/** @typedef {'base64' | 'base64url'} SignatureEncoding */
/** @typedef {'exact' | 'lenient'} SignatureDecoding */

/**
 * Signs a framed statement and returns the signature text.
 * @param {Uint8Array} bytes
 * @param {import('node:crypto').KeyObject} privateKey An Ed25519 private key.
 * @param {SignatureEncoding} encoding
 */
export function encodeSignature(bytes, privateKey, encoding) {
  return sign(null, bytes, privateKey).toString(encoding);
}

/**
 * Decodes signature text. Throws as Buffer.from does for a value it cannot decode at all.
 * @param {string} text
 * @param {SignatureEncoding} encoding
 * @param {SignatureDecoding} decoding
 * @returns {Buffer | null} The signature, or null for text that exact decoding refuses.
 */
export function decodeSignature(text, encoding, decoding) {
  const signature = Buffer.from(text, encoding);
  if (decoding === 'lenient' || (signature.length === 64 && signature.toString(encoding) === text)) return signature;
  return null;
}

/**
 * @param {Uint8Array} bytes The framed statement.
 * @param {import('node:crypto').KeyObject} publicKey An Ed25519 public key.
 * @param {Buffer | null} signature A decoded signature; null (refused text) does not verify.
 */
export function verifySignature(bytes, publicKey, signature) {
  return signature !== null && verify(null, bytes, publicKey, signature);
}
