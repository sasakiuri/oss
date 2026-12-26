// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { statfsSync } from 'node:fs';

import { ApiError } from '../../wire.mjs';

const criticalBytes = 512n * 1024n * 1024n;

export function requireReportSpace(db, pendingBytes = 0) {
  let disk;
  try {
    disk = statfsSync(db.location(), { bigint: true });
  } catch {
    throw new ApiError(503, 'REPORT_SPACE_UNAVAILABLE', 'Could not check free space on the ledger volume.');
  }
  const { page_size, page_count, max_page_count, freelist_count } = db
    .prepare(
      'SELECT page_size, page_count, max_page_count, freelist_count FROM pragma_page_size(), pragma_page_count(), pragma_max_page_count(), pragma_freelist_count()',
    )
    .get();
  const availableInLedger = BigInt(max_page_count - page_count + freelist_count) * BigInt(page_size);
  const required = criticalBytes + BigInt(pendingBytes);
  if (disk.bavail * disk.bsize <= required || availableInLedger <= required)
    throw new ApiError(
      503,
      'REPORT_STORAGE_CRITICAL',
      'Report generation stopped to preserve space for original filings. Check the ledger volume and database limit before retrying.',
    );
}
