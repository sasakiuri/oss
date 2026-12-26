// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { finalPlacementReviewService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { FiledPlacingReturn } from '@/shared/ipc/contracts';

import {
  placementsInput,
  returnRanks,
  sourceRanks,
  statusRanks,
  type PlacementRanks,
  type ReturnRegister,
} from './placementRanks';

/**
 * Owns the Final placement review of one event: the review status, the supplementary returns, the placements draft
 * (ranks, chosen return, original to file and rule reference) and the commands. Loading the status resets the
 * placements draft to its ranks and closes the returns. One busy flag and one error cover the commands and the
 * status; each clears the error when it starts. A recording command reloads the status, then runs `onChanged`.
 */
export function useFinalPlacementReview(eventId: string, onChanged: () => void) {
  const { busy, error, setError, run } = useAsyncAction();
  const [register, setRegister] = useState<ReturnRegister | null>(null);
  const [attachmentId, setAttachmentId] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [ranks, setRanks] = useState<PlacementRanks>({});
  const [ruleReference, setRuleReference] = useState('6.17');
  const review = useScopedQuery(eventId, {
    fetch: async () => unwrap(await finalPlacementReviewService.getStatus({ eventId })),
    setError,
    failure: 'Failed to load Final placement review',
    onData: (loaded) => {
      setRegister(null);
      setSelectedId('');
      setAttachmentId('');
      setRanks(statusRanks(loaded.results));
    },
  });
  const status = review.data;

  /** Takes the places and the rule reference of a return; no return keeps the projected ranks. */
  function chooseReturn(branch: FiledPlacingReturn | undefined) {
    setSelectedId(branch?.id ?? '');
    if (!status) return;
    setRanks(returnRanks(status.results, branch));
    if (branch) setRuleReference(branch.paper.ruleReference);
  }

  const commands = {
    /** Opens the returns and chooses the one the current review used. */
    openReturns: () =>
      run(async () => {
        const data = unwrap(await finalPlacementReviewService.getPlacingReturns({ eventId }));
        setRegister(data);
        const current = data.branches.find((branch) => branch.id === status?.currentReview?.placingReturnId);
        if (current) chooseReturn(current);
      }, 'Failed to load supplementary returns'),
    /** Files a return from the chosen original against the shown scoring revision and chooses it. */
    fileReturn: async (officialName: string) => {
      if (!status || !attachmentId) return;
      await run(async () => {
        const branch = unwrap(
          await finalPlacementReviewService.filePlacingReturn({
            eventId,
            fileId: attachmentId,
            scoringRevision: status.scoringRevision,
            officialName,
          }),
        );
        setRegister(unwrap(await finalPlacementReviewService.getPlacingReturns({ eventId })));
        chooseReturn(branch);
      }, 'Failed to file supplementary return');
    },
    /** Records the entered placements with the chosen return. */
    record: async ({ statement, officialName }: { statement: string; officialName: string }) => {
      if (!status) return;
      await run(async () => {
        const response = await finalPlacementReviewService.record({
          eventId,
          scoringRevision: status.scoringRevision,
          placements: placementsInput(status.results, ranks),
          ...(selectedId ? { placingReturnId: selectedId } : {}),
          ruleReference,
          statement,
          officialName,
        });
        unwrap(response);
        await review.reload();
        onChanged();
      }, 'Failed to record Final placement review');
    },
    /** Revokes the current review; `onSaved` runs before the reload. */
    revoke: async ({ reason, officialName }: { reason: string; officialName: string }, onSaved: () => void) => {
      const currentReview = status?.currentReview;
      if (!currentReview) return;
      await run(async () => {
        const response = await finalPlacementReviewService.revoke({
          reviewId: currentReview.id,
          ruleReference,
          reason,
          officialName,
        });
        unwrap(response);
        onSaved();
        await review.reload();
        onChanged();
      }, 'Failed to revoke Final placement review');
    },
  };

  return {
    status,
    loading: review.loading,
    busy,
    error,
    register,
    attachmentId,
    setAttachmentId,
    selectedId,
    selectedReturn: register?.branches.find((row) => row.id === selectedId),
    chooseReturn,
    ranks,
    setRank: (participantId: string, rank: string) => setRanks((current) => ({ ...current, [participantId]: rank })),
    restoreSourceRanks: () => {
      if (!status) return;
      setSelectedId('');
      setRanks(sourceRanks(status.results));
    },
    ruleReference,
    setRuleReference,
    commands,
  };
}
