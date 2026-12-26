// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

import { localeOrderedJson } from '@/main/domain/localeOrderedJson';

/**
 * The fingerprint of the original Lane frame a shot receipt carries: its payload without the delivery fields a replay
 * may change (`isReplay`, `publishedAt`). Receipts with the same fingerprint carry the same original; the original
 * frame and its recorded values are immutable. Stored observation review revisions are built from it.
 */
export function originalReceiptFingerprint(payloadJson: string): string {
  const { isReplay: _replay, publishedAt: _delivery, ...original } = JSON.parse(payloadJson) as Record<string, unknown>;
  return createHash('sha256').update(localeOrderedJson(original)).digest('hex');
}
