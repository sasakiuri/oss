import { useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { useConfirmDialogStore } from '@/renderer/presentation/stores/ui/confirmDialog.store';
import { squaddingService } from '@/renderer/services';
import { unwrap, unwrapData } from '@/renderer/services/serviceError';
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

const noDraws: readonly SquaddingDrawDto[] = [];

/**
 * Owns the computer draws of one event: the stored draws, read when the event changes, on `load` and after each
 * command, the selected draw, which a command selects, and the draw, approve, apply and void commands. Applying asks
 * for confirmation first and calls `onApplied` once the draw was applied.
 */
export function useSquadding({ eventId, competitionTypeId, relayCount, firingPointCount, onApplied }: SquaddingScope) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { busy, error, setError, run: perform } = useAsyncAction();
  const query = useScopedQuery<SquaddingDrawDto[]>(eventId, {
    fetch: async () => unwrap(await squaddingService.list({ eventId })),
    setError,
    onData: (listed) => setSelectedId((current) => current ?? listed[0]?.id ?? null),
  });
  const draws = query.data ?? noDraws;
  const selected = draws.find((draw) => draw.id === selectedId) ?? draws[0] ?? null;
  const load = query.reload;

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
