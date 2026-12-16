// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useState } from 'react';

import { reserveLaneTransfersService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { ReserveTransferWorkspaceDto } from '@/shared/ipc/contracts';
import type { ReserveLaneTransferRequest } from '@sasakiuri/saika-protocol/ReserveLaneTransfer';

type ResumeGrant = Parameters<typeof reserveLaneTransfersService.resume>[0];

/**
 * Owns the reserve Lane transfers of one competition: the transfer workspace, read while the panel is `open` and after
 * each command, the draft request, whose ID is renewed after each prepared snapshot, the confirmed transfer, and the
 * transfer commands. A command keeps its failure when the workspace cannot be read afterwards.
 */
export function useReserveLaneTransfers(competitionId: string, open: boolean) {
  const [workspace, setWorkspace] = useState<ReserveTransferWorkspaceDto>([]);
  const [request, setRequest] = useState<ReserveLaneTransferRequest>({
    id: crypto.randomUUID(),
    competitionId,
    sourceLaneId: '',
    destinationLaneId: '',
    officialName: '',
    statement: '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const load = useCallback(async () => {
    setWorkspace(unwrap(await reserveLaneTransfersService.workspace({ competitionId }), 'Reserve transfer failed'));
  }, [competitionId]);
  useEffect(() => {
    if (open) void load().catch((caught: unknown) => setError(errorMessage(caught, 'Unable to load transfers')));
  }, [load, open]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (caught) {
      setError(errorMessage(caught, 'Transfer failed'));
    } finally {
      try {
        await load();
      } catch {
        /* Retain the original failure for retry. */
      }
      setBusy(false);
    }
  };

  const commands = {
    /** Prepares the source snapshot of the draft request. */
    prepare: () =>
      run(async () => {
        unwrap(await reserveLaneTransfersService.prepare(request), 'Reserve transfer failed');
        setRequest((current) => ({ ...current, id: crypto.randomUUID() }));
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
      }),
    retry: (saved: ReserveLaneTransferRequest) =>
      run(async () => {
        unwrap(await reserveLaneTransfersService.prepare(saved), 'Reserve transfer failed');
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

  return { workspace, request, setRequest, error, busy, confirmed, setConfirmed, commands };
}
