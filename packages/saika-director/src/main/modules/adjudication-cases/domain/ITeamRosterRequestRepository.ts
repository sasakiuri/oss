// SPDX-License-Identifier: Apache-2.0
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

/** A filed roster request as it concerns one participant or Mixed Team pair. */
export interface ParticipantRosterRequest {
  readonly caseId: string;
  readonly teamId: string;
  readonly rosterRevision: number;
  readonly rosterDigest: string;
  readonly receivedAt: string;
  /** The request's filed roster lists the participant. */
  readonly previouslyListed: boolean;
  /** The request proposes the participant. */
  readonly proposed: boolean;
}

/** The filed roster requests that concern a participant, as other workflows list them. */
export interface IParticipantRosterRequests {
  /**
   * The event's requests that list or propose the participant or, for a Mixed Team pair (whose ID is its team ID),
   * concern its team, in filing order.
   */
  touching(
    eventId: string,
    participantId: string,
    subjectKind: 'INDIVIDUAL' | 'MIXED_TEAM',
  ): ParticipantRosterRequest[];
}
