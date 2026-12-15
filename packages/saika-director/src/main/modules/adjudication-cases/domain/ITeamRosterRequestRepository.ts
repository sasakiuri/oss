// SPDX-License-Identifier: MIT
import type { FiledRosterRequest, FiledRosterRuling } from '@/shared/ipc/contracts/teamRosterRequest.schema';

/** The newest approved roster of a team: the filed request whose proposed members the ruling approved. */
export interface ApprovedTeamRoster {
  readonly revision: number;
  readonly request: FiledRosterRequest;
  readonly ruling: FiledRosterRuling;
}

/** Filed roster change requests and the rulings that approved them. */
export interface ITeamRosterRequestRepository {
  /** Runs `work` in one transaction that reads a consistent snapshot. */
  read<T>(work: () => T): T;
  /** Runs `work` in one immediate (writing) transaction. */
  transaction<T>(work: () => T): T;
  findByCaseIds(caseIds: readonly string[]): Map<string, FiledRosterRequest>;
  saveRequest(caseId: string, filed: FiledRosterRequest): void;
  findRuling(requestId: string): FiledRosterRuling | undefined;
  latestApproved(eventId: string, teamId: string): ApprovedTeamRoster | undefined;
  saveRuling(ruling: FiledRosterRuling, revision: number): void;
}
