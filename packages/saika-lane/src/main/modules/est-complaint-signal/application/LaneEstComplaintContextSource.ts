// SPDX-License-Identifier: MIT

import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { resolveCompetitionShotPlacement } from '@/main/modules/competition/domain/ShotCompetitionPlacement';
import type { ILaneAssignmentReader } from '@/main/modules/lane-assignment';
import { captureLaneSignalContext, type LaneSignalContextWording } from '@/main/modules/lane-signal';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { ITimedTargetControl } from '@/main/modules/timed-target';

import type { EstComplaintSignalContext } from '../domain/EstComplaintSignalState';
import type { IEstComplaintSignalContextSource } from '../domain/IEstComplaintSignalContextSource';

const WORDING: LaneSignalContextWording = {
  inactiveCompetition: 'An EST complaint can only be declared during an active competition',
  unassignedAthlete: 'An assigned athlete is required to declare an EST complaint',
};

/** Reads the current competition, athlete assignment, session and latest shot as one trusted snapshot. */
export class LaneEstComplaintContextSource implements IEstComplaintSignalContextSource {
  constructor(
    private readonly competitions: ICompetitionRepository,
    private readonly sessions: ISessionRepository,
    private readonly assignments: Pick<ILaneAssignmentReader, 'current'>,
    private readonly timedTargets: Pick<ITimedTargetControl, 'getState'>,
  ) {}

  async capture(): Promise<EstComplaintSignalContext> {
    const { competitions, sessions, assignments, timedTargets } = this;
    const { context, competition, session, stage } = await captureLaneSignalContext(
      { competitions, sessions, assignments, timedTargets },
      WORDING,
    );

    const shotsInCurrentSeries = session.allShots
      .map((shot) => ({
        shot,
        placement: resolveCompetitionShotPlacement(shot, session.allShots, competition),
      }))
      .filter(
        ({ shot, placement }) =>
          shot.mode.value === session.mode.value &&
          placement.stageIndex === competition.currentStageIndex &&
          placement.seriesIndex === competition.currentSeriesIndex,
      )
      .sort((left, right) => left.placement.shotNumberInSeries - right.placement.shotNumberInSeries);
    const latest = shotsInCurrentSeries.at(-1) ?? null;

    const recovery = competition.config.timedTarget?.recovery;
    const procedure =
      session.mode.value === 'MATCH' && recovery?.procedure === 'QUALIFICATION'
        ? recovery.missingShotComplaints?.find((item) => item.stageId === stage.id)
        : undefined;
    return {
      ...(competition.config.rulePackIdentity && competition.config.round
        ? {
            rules: {
              round: competition.config.round,
              identity: competition.config.rulePackIdentity,
              procedures: competition.config.estComplaints?.procedures ?? [],
            },
          }
        : {}),
      ...(procedure
        ? {
            missingShotProcedure: {
              notification: procedure.notification,
              seriesRepeatAllowed: procedure.seriesRepeatAllowed,
              ruleReference: procedure.ruleReference,
            },
          }
        : {}),
      ...context,
      lastShot: latest
        ? {
            shotId: latest.shot.id,
            shotNumberInSeries: latest.placement.shotNumberInSeries,
            firedAt: latest.shot.timestamp.toISOString(),
            receivedAt: latest.shot.receivedAt.toISOString(),
          }
        : null,
    };
  }
}
