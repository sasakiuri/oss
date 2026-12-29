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

type TransferLane = Pick<LaneIdentity, 'laneId'>;
type TransferAction<Operation extends ReserveLaneTransferAction['operation']> = Extract<
  ReserveLaneTransferAction,
  { operation: Operation }
>;

interface TransferState {
  readonly bundle: ReserveLaneTransferBundle | undefined;
  readonly phases: ReadonlySet<ReserveLaneTransferEntry['phase']>;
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
  lane: TransferLane,
): TransferPlan {
  const reference = transferReference(action);
  const history = journal.list(reference.id);
  const bundle = history[0]?.bundle;
  const expected = 'competitionId' in reference ? reference.competitionId : bundle?.request.competitionId;
  if (expected !== competitionId) throw new Error('Transfer does not belong to this competition');
  const { operation } = action;
  const phases = new Set(history.map((entry) => entry.phase));
  if (bundle && phases.has('CANCELLED')) {
    if (operation === 'CANCEL_SOURCE' || operation === 'CANCEL_TARGET') return { operation: 'REPLAY', bundle };
    throw new Error('Transfer was cancelled');
  }

  const state = { bundle, phases };
  switch (operation) {
    case 'PREPARE_SOURCE':
    case 'STAGE_TARGET':
      return planPreparation(action, state, lane);
    case 'CANCEL_SOURCE':
    case 'CANCEL_TARGET':
      return planCancellation(action, state, lane);
    case 'RETIRE_SOURCE':
    case 'ACTIVATE_TARGET':
      return planHandoff(action, state, lane);
  }
}

function planPreparation(
  action: TransferAction<'PREPARE_SOURCE' | 'STAGE_TARGET'>,
  { bundle }: TransferState,
  lane: TransferLane,
): TransferPlan {
  const { operation } = action;
  if (operation === 'PREPARE_SOURCE') {
    const { request } = action;
    if (request.sourceLaneId !== lane.laneId() || request.sourceLaneId === request.destinationLaneId)
      throw new Error('Invalid source or destination Lane');
    if (!bundle) return { operation, request };
    if (canonicalJson(bundle.request) !== canonicalJson(request))
      throw new Error('Transfer ID is bound to different instructions');
    return { operation: 'REPLAY', bundle };
  }

  const { digest, ...content } = action.bundle;
  if (digest !== reserveTransferDigest(content)) throw new Error('Transfer snapshot digest does not match');
  if (action.bundle.request.destinationLaneId !== lane.laneId())
    throw new Error('Snapshot is bound to another destination Lane');
  if (!bundle) return { operation, bundle: action.bundle };
  if (bundle.digest !== digest) throw new Error('Transfer ID is bound to another snapshot');
  return { operation: 'REPLAY', bundle };
}

function planCancellation(
  action: TransferAction<'CANCEL_SOURCE' | 'CANCEL_TARGET'>,
  { bundle, phases }: TransferState,
  lane: TransferLane,
): TransferPlan {
  const { operation } = action;
  if (operation === 'CANCEL_SOURCE') {
    if (!bundle || bundle.digest !== action.digest || bundle.request.sourceLaneId !== lane.laneId())
      throw new Error('Source snapshot not found');
    if (phases.has('SOURCE_RETIRED')) throw new Error('Source retirement has already completed');
    return { operation, bundle };
  }

  // A cancellation can reach the target before staging, so verify the supplied snapshot.
  if (phases.has('TARGET_ACTIVATING') || phases.has('TARGET_ACTIVE'))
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

function planHandoff(
  action: TransferAction<'RETIRE_SOURCE' | 'ACTIVATE_TARGET'>,
  { bundle, phases }: TransferState,
  lane: TransferLane,
): TransferPlan {
  const { operation } = action;
  const snapshot = preparedSnapshot(bundle, action.digest);
  if (operation === 'RETIRE_SOURCE') {
    if (snapshot.request.sourceLaneId !== lane.laneId()) throw new Error('This Lane is not the transfer source');
    if (phases.has('SOURCE_RETIRED')) return { operation: 'REPLAY', bundle: snapshot };
    return { operation, bundle: snapshot, retry: phases.has('SOURCE_RETIRING') };
  }
  if (action.sourceRetired !== true || snapshot.request.destinationLaneId !== lane.laneId())
    throw new Error('Source retirement confirmation is required for this destination');
  if (phases.has('TARGET_ACTIVE')) return { operation: 'REPLAY', bundle: snapshot };
  return { operation, bundle: snapshot, retry: phases.has('TARGET_ACTIVATING') };
}
