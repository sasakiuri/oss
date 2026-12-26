// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@sasakiuri/saika-rules';
import {
  ReserveLaneTransferBundleSchema,
  type ReserveLaneTransferRequest,
} from '@sasakiuri/saika-protocol/ReserveLaneTransfer';
import { z } from 'zod';

import { sha256Hex } from '@/main/domain/sha256Json';

import type { IReserveTransferRepository } from '../domain/IReserveTransferRepository';

/** A transfer the target Lane activated, with the Lane session and athlete it carried. */
export type CompletedReserveTransfer = ReserveLaneTransferRequest & { sessionId: string; athleteId: string };

/**
 * The competition's transfers whose target activated the exact bundle the source prepared, for display
 * continuity. A bundle that does not match its request, its digest or the competition is left out.
 */
export function completedReserveTransfers(
  transfers: Pick<IReserveTransferRepository, 'list' | 'entries'>,
  competitionId: string,
): CompletedReserveTransfer[] {
  const digest = (value: unknown) => sha256Hex(canonicalJson(value));
  return transfers.list(competitionId).flatMap((request) => {
    const entries = transfers.entries(request.id);
    const prepared = ReserveLaneTransferBundleSchema.safeParse(
      entries.find((entry) => entry.operation === 'SOURCE_PREPARED')?.detail,
    );
    const activated = ReserveLaneTransferBundleSchema.safeParse(
      entries.find((entry) => entry.operation === 'TARGET_ACTIVE')?.detail,
    );
    if (!prepared.success || !activated.success) return [];
    const { digest: preparedDigest, ...content } = prepared.data;
    if (
      request.competitionId !== competitionId ||
      request.sourceLaneId === request.destinationLaneId ||
      digest(request) !== digest(content.request) ||
      digest(content) !== preparedDigest ||
      digest(prepared.data) !== digest(activated.data)
    )
      return [];
    try {
      // Lane owns the opaque snapshot. Read only the identities needed for display continuity.
      const competition = z
        .object({ id: z.string().uuid(), sessionId: z.string().uuid() })
        .parse(JSON.parse(content.competitionJson));
      const session = z.object({ id: z.string().uuid() }).parse(JSON.parse(content.sessionJson));
      const assignment = z
        .object({ competitionId: z.string().uuid(), athlete: z.object({ id: z.string().min(1) }) })
        .parse(JSON.parse(content.assignmentJson));
      if (
        competition.id !== competitionId ||
        session.id !== competition.sessionId ||
        assignment.competitionId !== competitionId ||
        assignment.athlete.id !== content.summary.athleteId
      )
        return [];
      return [{ ...request, sessionId: session.id, athleteId: content.summary.athleteId }];
    } catch {
      return [];
    }
  });
}
