import { describe, expect, it, vi } from 'vitest';

import { rangeInterruptionsModule } from '@/main/modules/range-interruptions/rangeInterruptions.module';
import { SqliteRangeInterruptionRepository } from '@/main/modules/range-interruptions/infra/SqliteRangeInterruptionRepository';
import type { AnyDomainEvent } from '@/main/shared-infra/events/EventBus';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes';

import { migratedDatabase } from '../../../../helpers/database';

describe('rangeInterruptionsModule', () => {
  it('observes Qualification recovery states and shots from registration until it stops', async () => {
    const database = migratedDatabase();
    const listeners = new Map<string, (event: AnyDomainEvent) => void>();
    try {
      const output = rangeInterruptionsModule.register({
        database,
        eventBus: {
          on: (eventType: string, handler: (event: AnyDomainEvent) => void) => {
            listeners.set(eventType, handler);
            return () => listeners.delete(eventType);
          },
        } as never,
        commandBus: { execute: vi.fn() } as never,
        ipcRouter: { register: vi.fn() } as never,
        rangeInterruptionRepository: new SqliteRangeInterruptionRepository(database),
        competitionTypeRegistry: new CompetitionTypeRegistry(),
      });

      expect([...listeners.keys()]).toEqual([
        'QualificationRecoveryStateObserved',
        'QualificationRecoveryShotObserved',
      ]);
      await output?.lifecycle?.[0]?.start();
      await output?.lifecycle?.[0]?.stop();
      expect(listeners.size).toBe(0);
    } finally {
      database.close();
    }
  });
});
