// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

import type {
  ReserveLaneTransferAction,
  ReserveLaneTransferBundle,
  ReserveLaneTransferRequest,
} from '@sasakiuri/saika-protocol/ReserveLaneTransfer';
import { canonicalJson } from '@sasakiuri/saika-rules';

import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';

import type { IReserveLaneTransferJournal, ReserveLaneTransferEntry } from '../domain/ReserveLaneTransfer';

export function reserveTransferDigest(bundle: Omit<ReserveLaneTransferBundle, 'digest'>): string {
  return createHash('sha256').update(canonicalJson(bundle)).digest('hex');
}

type TransferPlan =
  | { operation: 'PREPARE_SOURCE'; request: ReserveLaneTransferRequest }
  | { operation: 'REPLAY' | 'STAGE_TARGET' | 'CANCEL_SOURCE' | 'CANCEL_TARGET'; bundle: ReserveLaneTransferBundle }
  | { operation: 'RETIRE_SOURCE' | 'ACTIVATE_TARGET'; bundle: ReserveLaneTransferBundle; retry: boolean };

function preparedSnapshot(bundle: ReserveLaneTransferBundle | undefined, digest: string) {
  if (!bundle || bundle.digest !== digest) throw new Error('Prepared transfer snapshot not found');
  return bundle;
}

/** Commands referring to a prepared snapshot take their competition from the journal. */
function transferReference(action: ReserveLaneTransferAction) {
  if (action.operation === 'PREPARE_SOURCE') return action.request;
  if ('bundle' in action) return action.bundle.request;
  return { id: action.id };
}

/** Decide against the journal inside the serial queue. Replays return the first snapshot without new writes. */
export function planReserveTransfer(
  competitionId: string,
  action: ReserveLaneTransferAction,
  journal: Pick<IReserveLaneTransferJournal, 'list'>,
  lane: Pick<LaneIdentity, 'laneId'>,
): TransferPlan {
  const reference = transferReference(action);
  const history = journal.list(reference.id);
  const bundle = history[0]?.bundle;
  const recorded = (phase: ReserveLaneTransferEntry['phase']) => history.some((entry) => entry.phase === phase);
  const expected = 'competitionId' in reference ? reference.competitionId : bundle?.request.competitionId;
  if (expected !== competitionId) throw new Error('Transfer does not belong to this competition');
  const { operation } = action;
  if (bundle && recorded('CANCELLED')) {
    if (operation === 'CANCEL_SOURCE' || operation === 'CANCEL_TARGET') return { operation: 'REPLAY', bundle };
    throw new Error('Transfer was cancelled');
  }

  switch (operation) {
    case 'PREPARE_SOURCE': {
      const { request } = action;
      if (request.sourceLaneId !== lane.laneId() || request.sourceLaneId === request.destinationLaneId)
        throw new Error('Invalid source or destination Lane');
      if (!bundle) return { operation, request };
      if (canonicalJson(bundle.request) !== canonicalJson(request))
        throw new Error('Transfer ID is bound to different instructions');
      return { operation: 'REPLAY', bundle };
    }
    case 'STAGE_TARGET': {
      const { digest, ...content } = action.bundle;
      if (digest !== reserveTransferDigest(content)) throw new Error('Transfer snapshot digest does not match');
      if (action.bundle.request.destinationLaneId !== lane.laneId())
        throw new Error('Snapshot is bound to another destination Lane');
      if (!bundle) return { operation, bundle: action.bundle };
      if (bundle.digest !== digest) throw new Error('Transfer ID is bound to another snapshot');
      return { operation: 'REPLAY', bundle };
    }
    case 'CANCEL_TARGET': {
      if (recorded('TARGET_ACTIVATING') || recorded('TARGET_ACTIVE'))
        throw new Error('Target activation has already started');
      const { digest, ...content } = action.bundle;
      if (
        action.bundle.request.destinationLaneId !== lane.laneId() ||
        digest !== reserveTransferDigest(content) ||
        (bundle && bundle.digest !== digest)
      )
        throw new Error('Cancellation is bound to another destination or snapshot');
      return { operation, bundle: action.bundle };
    }
    case 'CANCEL_SOURCE':
      if (!bundle || bundle.digest !== action.digest || bundle.request.sourceLaneId !== lane.laneId())
        throw new Error('Source snapshot not found');
      if (recorded('SOURCE_RETIRED')) throw new Error('Source retirement has already completed');
      return { operation, bundle };
    case 'RETIRE_SOURCE': {
      const snapshot = preparedSnapshot(bundle, action.digest);
      if (snapshot.request.sourceLaneId !== lane.laneId()) throw new Error('This Lane is not the transfer source');
      if (recorded('SOURCE_RETIRED')) return { operation: 'REPLAY', bundle: snapshot };
      return { operation, bundle: snapshot, retry: recorded('SOURCE_RETIRING') };
    }
    case 'ACTIVATE_TARGET': {
      const snapshot = preparedSnapshot(bundle, action.digest);
      if (action.sourceRetired !== true || snapshot.request.destinationLaneId !== lane.laneId())
        throw new Error('Source retirement confirmation is required for this destination');
      if (recorded('TARGET_ACTIVE')) return { operation: 'REPLAY', bundle: snapshot };
      return { operation, bundle: snapshot, retry: recorded('TARGET_ACTIVATING') };
    }
  }
}
