// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { RangeOfficerRequestService } from '@/main/modules/range-officer-request';
import { SqliteRangeOfficerRequestRepository } from '@/main/modules/range-officer-request/infra/SqliteRangeOfficerRequestRepository';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';

describe('RangeOfficerRequestService', () => {
  it('restores the latest declaration after the clock moves behind an earlier clearance', () => {
    const database = createSqliteDb(':memory:');
    const repository = new SqliteRangeOfficerRequestRepository(database);
    const service = new RangeOfficerRequestService(repository);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const first = service.declare({ category: 'TARGET' });
      service.clear({ requestId: first.requestId, clearedBy: 'Lane user' });
      vi.setSystemTime(Date.now() - 60_000);
      const latest = service.declare({ category: 'SAFETY' });

      expect(new RangeOfficerRequestService(repository).getState()).toEqual(latest);
    } finally {
      vi.useRealTimers();
      database.close();
    }
  });

  it('persists an append-only request and clearance across service reconstruction', () => {
    const database = createSqliteDb(':memory:');
    const repository = new SqliteRangeOfficerRequestRepository(database);
    const service = new RangeOfficerRequestService(repository);

    const active = service.declare({ category: 'TARGET', message: 'Target display needs inspection' });
    expect(active).toMatchObject({ status: 'ACTIVE', category: 'TARGET' });
    expect(() => service.declare({ category: 'ASSISTANCE' })).toThrow('already active');

    const cleared = service.clear({ requestId: active.requestId, clearedBy: 'Lane user' });
    expect(cleared).toMatchObject({ status: 'CLEARED', requestId: active.requestId });
    expect(new RangeOfficerRequestService(repository).getState()).toMatchObject({
      status: 'CLEARED',
      requestId: active.requestId,
    });
    expect(() => database.prepare('UPDATE range_officer_request_events SET category = ?').run('OTHER')).toThrow(
      'append-only',
    );
    database.close();
  });

  it('keeps SAFETY as an assistance category without owning a stop transition', () => {
    const database = createSqliteDb(':memory:');
    const service = new RangeOfficerRequestService(new SqliteRangeOfficerRequestRepository(database));

    expect(service.declare({ category: 'SAFETY' })).toMatchObject({ status: 'ACTIVE', category: 'SAFETY' });
    database.close();
  });
});
