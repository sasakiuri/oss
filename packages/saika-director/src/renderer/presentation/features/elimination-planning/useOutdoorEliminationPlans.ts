import { useCallback, useEffect, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { eliminationPlanningService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { OutdoorEliminationPlanDto } from '@/shared/ipc/contracts';

/** The entered venue capacity, author and waiver of a new assessment, as the operator typed them. */
export interface EliminationAssessmentDraft {
  readonly capacity: string;
  readonly firstPoint: string;
  readonly unavailable: string;
  readonly createdBy: string;
  readonly waive: boolean;
  readonly officialName: string;
  readonly statement: string;
}

/** The official and the audit statement of an entry appended to the latest plan. */
export interface EliminationPlanSignature {
  readonly officialName: string;
  readonly statement: string;
}

/**
 * Owns the Outdoor Elimination plans of one event: the list, read when the panel opens and on `load`, and the commands
 * that create an assessment or append an approval, a quota announcement or a void to the latest plan. A command stores
 * the plan it returns in place of the listed one. A failed read shows its error and keeps the plans.
 */
export function useOutdoorEliminationPlans(eventId: string) {
  const [plans, setPlans] = useState<OutdoorEliminationPlanDto[]>([]);
  const { busy, error, setError, run: perform } = useAsyncAction();
  const latest = plans.at(-1) ?? null;

  const load = useCallback(async () => {
    try {
      setPlans(unwrap(await eliminationPlanningService.list({ eventId })));
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, [eventId]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = (operation: () => Promise<OutdoorEliminationPlanDto>) =>
    perform(async () => {
      const updated = await operation();
      setPlans((current) => {
        const without = current.filter((plan) => plan.id !== updated.id);
        return [...without, updated];
      });
    });

  const create = async ({
    capacity,
    firstPoint,
    unavailable,
    createdBy,
    waive,
    officialName,
    statement,
  }: EliminationAssessmentDraft) => {
    const pointCount = Number(capacity);
    const firstFiringPoint = Number(firstPoint);
    const unavailableFiringPoints = unavailable.trim()
      ? unavailable
          .trim()
          .split(/[\s,]+/)
          .map(Number)
      : [];
    if (
      ![firstFiringPoint, pointCount, ...unavailableFiringPoints].every(
        (number) => Number.isSafeInteger(number) && number > 0,
      )
    ) {
      setError('Enter positive whole numbers for venue capacity and firing points.');
      return;
    }
    await run(async () => {
      const response = await eliminationPlanningService.create({
        eventId,
        venueCapacity: { firstFiringPoint, pointCount, unavailableFiringPoints },
        createdBy: createdBy.trim(),
        ...(waive
          ? {
              waiver: {
                authorityRole: 'TECHNICAL_DELEGATE' as const,
                officialName: officialName.trim(),
                reason: 'SCHEDULE_LIMITATIONS' as const,
                statement: statement.trim(),
              },
            }
          : {}),
      });
      return unwrap(response);
    });
  };

  const append = async (
    action: 'approve' | 'announceQuotas' | 'voidPlan',
    { officialName, statement }: EliminationPlanSignature,
  ) => {
    if (!latest || !officialName.trim() || !statement.trim()) return;
    await run(async () => {
      const response = await eliminationPlanningService[action]({
        planId: latest.id,
        officialName: officialName.trim(),
        statement: statement.trim(),
      });
      return unwrap(response);
    });
  };

  return { latest, busy, error, load, create, append };
}
