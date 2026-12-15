// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';

import { canonicalWireValue } from '@sasakiuri/saika-protocol/v3/json';

/** The `sha256:` digest of a value's canonical wire bytes, as records, proposals and cuts carry it. */
export function wireDigest(value: unknown): string {
  return 'sha256:' + createHash('sha256').update(canonicalWireValue(value)).digest('hex');
}
