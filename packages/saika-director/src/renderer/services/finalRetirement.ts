// SPDX-License-Identifier: Apache-2.0
import { unwrap, type DataResponse } from './serviceError';
import type {
  FinalControlDecisionDto,
  MixedTeamFinalDecisionDto,
  RetireFinalControlDecisionPayload,
} from '@/shared/ipc/contracts';

type Decision = FinalControlDecisionDto | MixedTeamFinalDecisionDto;

export function pendingRetirement<T extends Decision>(decisions: readonly T[]): T | null {
  return [...decisions].reverse().find((decision) => !decision.voided && !decision.commandCompleted) ?? null;
}

/** A partially delivered command must resume under its original decision ID. */
export async function retireAtCheckpoint<T extends Decision>(
  pending: T | null,
  officialName: string,
  service: { retire: (input: RetireFinalControlDecisionPayload) => Promise<DataResponse<T>> },
  record: (name: string) => Promise<DataResponse<T>>,
) {
  const name = officialName.trim();
  const decision = pending ?? unwrap(await record(name));
  unwrap(await service.retire({ decisionId: decision.id, officialName: name }));
}
