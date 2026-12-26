// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

import { expect, it } from 'vitest';

import { wireDigest } from '../src/v3-node/wire-digest';

it('digests the canonical wire bytes of a value', () => {
  const canonical = '{"a":[2,1],"b":"é"}';
  const expected = 'sha256:' + createHash('sha256').update(canonical, 'utf8').digest('hex');
  expect(wireDigest({ b: 'é', a: [2, 1] })).toBe(expected);
  expect(wireDigest({ a: [2, 1], b: 'é', c: undefined })).toBe(expected);
  expect(wireDigest({ a: [1, 2], b: 'é' })).not.toBe(expected);
  expect(() => wireDigest({ a: Number.MAX_SAFE_INTEGER + 1 })).toThrow(RangeError);
});
