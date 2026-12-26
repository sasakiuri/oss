// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { reserveLaneTransfersService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { ReserveTransferWorkspaceDto } from '@/shared/ipc/contracts';
import type { ReserveLaneTransferRequest } from '@sasakiuri/saika-protocol/ReserveLaneTransfer';

type ResumeGrant = Parameters<typeof reserveLaneTransfersService.resume>[0];

const noTransfers: ReserveTransferWorkspaceDto = [];

/**
 * Owns the reserve Lane transfers of one competition: the transfer workspace, read while the panel is `open` and after
 * each command, the draft request, whose ID is renewed on preparation or cancellation, the confirmed transfer, and the
 * transfer commands. A command keeps its failure when the workspace cannot be read afterwards.
 */
export function useReserveLaneTransfers(competitionId: string, open: boolean) {
  const [request, setRequest] = useState<ReserveLaneTransferRequest>({
    id: crypto.randomUUID(),
    competitionId,
    sourceLaneId: '',
    destinationLaneId: '',
    officialName: '',
    statement: '',
  });
  const { busy, error, setError, run: perform } = useAsyncAction({ failure: 'Transfer failed' });
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const read = async (): Promise<ReserveTransferWorkspaceDto> =>
    unwrap(await reserveLaneTransfersService.workspace({ competitionId }), 'Reserve transfer failed');
  // Read while the panel is open; a read shows its failure but never clears the error.
  const query = useScopedQuery(competitionId, {
    fetch: read,
    setError,
    clearsError: 'never',
    failure: 'Unable to load transfers',
    enabled: open,
  });
  /** Runs a transfer command, then reads the workspace again; a failed read keeps the command's outcome. */
  const run = (action: () => Promise<void>) =>
    perform(async () => {
      try {
        await action();
      } finally {
        try {
          query.setNewest(await read());
        } catch {
          /* Retain the original failure for retry. */
        }
      }
    });

  // A failed preparation can already have bound this draft's ID to a saved request.
  const renewDraft = (id: string) =>
    setRequest((current) => (current.id === id ? { ...current, id: crypto.randomUUID() } : current));
  const commands = {
    /** Prepares the source snapshot of the draft request. */
    prepare: () =>
      run(async () => {
        unwrap(await reserveLaneTransfersService.prepare(request), 'Reserve transfer failed');
        renewDraft(request.id);
      }),
    /** Cancels the preparation of `id` with the official and statement of the draft request. */
    cancel: (id: string) =>
      run(async () => {
        const response = await reserveLaneTransfersService.cancel({
          id,
          officialName: request.officialName,
          statement: request.statement,
        });
        unwrap(response, 'Reserve transfer failed');
        renewDraft(id);
      }),
    retry: (saved: ReserveLaneTransferRequest) =>
      run(async () => {
        unwrap(await reserveLaneTransfersService.prepare(saved), 'Reserve transfer failed');
        renewDraft(saved.id);
      }),
    complete: (id: string, expectedDigest: string) =>
      run(async () => {
        const response = await reserveLaneTransfersService.complete({ id, expectedDigest, confirmed: true });
        unwrap(response, 'Reserve transfer failed');
        setConfirmed(null);
      }),
    resume: (grant: ResumeGrant) =>
      run(async () => {
        const response = await reserveLaneTransfersService.resume(grant);
        unwrap(response, 'Reserve transfer failed');
      }),
    resumeMatch: (id: string) =>
      run(async () => {
        const response = await reserveLaneTransfersService.resumeMatch({ id });
        unwrap(response, 'Reserve transfer failed');
      }),
  };

  return { workspace: query.data ?? noTransfers, request, setRequest, error, busy, confirmed, setConfirmed, commands };
}
