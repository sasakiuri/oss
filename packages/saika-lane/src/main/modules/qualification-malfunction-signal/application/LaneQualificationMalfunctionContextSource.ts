// SPDX-License-Identifier: MIT

import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ILaneAssignmentReader } from '@/main/modules/lane-assignment';
import { captureLaneSignalContext, type LaneSignalContextWording } from '@/main/modules/lane-signal';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { ITimedTargetControl } from '@/main/modules/timed-target';

import type { IQualificationMalfunctionSignalContextSource } from '../domain/IQualificationMalfunctionSignalContextSource';
import type { QualificationMalfunctionSignalContext } from '../domain/QualificationMalfunctionSignalState';

const WORDING: LaneSignalContextWording = {
  inactiveCompetition: 'A qualification malfunction can only be declared during an active competition',
  unassignedAthlete: 'An assigned athlete is required to declare a qualification malfunction',
};

/** Reads the current competition, athlete assignment, session and exposure as one trusted snapshot. */
export class LaneQualificationMalfunctionContextSource implements IQualificationMalfunctionSignalContextSource {
  constructor(
    private readonly competitions: ICompetitionRepository,
    private readonly sessions: ISessionRepository,
    private readonly assignments: Pick<ILaneAssignmentReader, 'current'>,
    private readonly timedTargets: Pick<ITimedTargetControl, 'getState'>,
  ) {}

  async capture(): Promise<QualificationMalfunctionSignalContext> {
    const { competitions, sessions, assignments, timedTargets } = this;
    return (await captureLaneSignalContext({ competitions, sessions, assignments, timedTargets }, WORDING)).context;
  }
}
