import { useCallback, useEffect, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useConfirmDialogStore } from '@/renderer/presentation/stores/ui/confirmDialog.store';
import { squaddingService } from '@/renderer/services';
import { errorMessage, unwrap, unwrapData } from '@/renderer/services/serviceError';
import type { SquaddingDrawDto } from '@/shared/ipc/contracts';

interface SquaddingScope {
  eventId: string;
  competitionTypeId: string;
  relayCount: number;
  firingPointCount: number;
  onApplied: () => Promise<void>;
}

/** The draw settings and the official's entries, as entered. */
interface SquaddingDraft {
  seed: string;
  firstFiringPoint: number;
  statusSectionPolicy: 'OFF' | 'END_OF_RELAY';
  officialName: string;
  statement: string;
}

/**
 * Owns the computer draws of one event: the stored draws, read when the event changes, on `load` and after each
 * command, the selected draw, which a command selects, and the draw, approve, apply and void commands. Applying asks
 * for confirmation first and calls `onApplied` once the draw was applied.
 */
export function useSquadding({ eventId, competitionTypeId, relayCount, firingPointCount, onApplied }: SquaddingScope) {
  const [draws, setDraws] = useState<SquaddingDrawDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { busy, error, setError, run: perform } = useAsyncAction();
  const selected = draws.find((draw) => draw.id === selectedId) ?? draws[0] ?? null;

  const load = useCallback(async () => {
    setError(null);
    try {
      const listed = unwrap(await squaddingService.list({ eventId }));
      setDraws(listed);
      setSelectedId((current) => current ?? listed[0]?.id ?? null);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, [eventId]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = (operation: () => ReturnType<typeof squaddingService.createDraw>) =>
    perform(async () => {
      setSelectedId(unwrapData(await operation(), 'Squadding operation failed').id);
      await load();
    });

  const createDraw = ({ seed, firstFiringPoint, statusSectionPolicy, officialName }: SquaddingDraft) =>
    run(() =>
      squaddingService.createDraw({
        eventId,
        competitionTypeId,
        seed: seed.trim(),
        relayCount,
        firstFiringPoint,
        firingPointCount,
        statusSectionPolicy,
        createdBy: officialName.trim(),
      }),
    );

  const approve = ({ officialName, statement }: SquaddingDraft) =>
    selected &&
    run(() =>
      squaddingService.approve({
        drawId: selected.id,
        officialName: officialName.trim(),
        statement: statement.trim(),
      }),
    );

  const apply = async ({ officialName, statement }: SquaddingDraft) => {
    if (!selected) return;
    const confirmed = await useConfirmDialogStore
      .getState()
      .openConfirm(
        `Apply approved draw ${selected.seed}? This replaces all current firing-point assignments for the event.`,
      );
    if (!confirmed) return;
    await run(async () => {
      const response = await squaddingService.apply({
        drawId: selected.id,
        officialName: officialName.trim(),
        statement: statement.trim(),
      });
      if (response.success) await onApplied();
      return response;
    });
  };

  const voidDraw = ({ officialName, statement }: SquaddingDraft) =>
    selected &&
    run(() =>
      squaddingService.voidDraw({
        drawId: selected.id,
        officialName: officialName.trim(),
        statement: statement.trim(),
      }),
    );

  const commands = { createDraw, approve, apply, voidDraw };

  return { draws, selected, setSelectedId, busy, error, load, commands };
}
