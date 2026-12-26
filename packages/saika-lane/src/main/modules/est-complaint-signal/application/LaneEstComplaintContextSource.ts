// SPDX-License-Identifier: Apache-2.0

import {
  CompetitionShotHistory,
  type CompetitionShotPlacement,
} from '@/main/modules/competition/domain/ShotCompetitionPlacement';
import {
  captureLaneSignalContext,
  type LaneSignalContextWording,
  type LaneSignalContextSources,
} from '@/main/modules/lane-signal';
import type { Shot } from '@/main/modules/session/domain/Shot';

import type { EstComplaintSignalContext } from '../domain/EstComplaintSignalState';
import type { IEstComplaintSignalContextSource } from '../domain/IEstComplaintSignalContextSource';

const WORDING: LaneSignalContextWording = {
  inactiveCompetition: 'An EST complaint can only be declared during an active competition',
  unassignedAthlete: 'An assigned athlete is required to declare an EST complaint',
};

/** Reads the current competition, athlete assignment, session and latest shot as one trusted snapshot. */
export class LaneEstComplaintContextSource implements IEstComplaintSignalContextSource {
  constructor(private readonly sources: LaneSignalContextSources) {}

  async capture(): Promise<EstComplaintSignalContext> {
    const { context, competition, session, stage } = await captureLaneSignalContext(this.sources, WORDING);

    const history = new CompetitionShotHistory(competition, session.allShots);
    let latest: { shot: Shot; placement: CompetitionShotPlacement } | null = null;
    for (const shot of session.allShots) {
      const placement = history.placement(shot);
      if (
        shot.mode.value !== context.phase ||
        placement.stageIndex !== competition.currentStageIndex ||
        placement.seriesIndex !== competition.currentSeriesIndex
      )
        continue;
      if (!latest || latest.placement.shotNumberInSeries <= placement.shotNumberInSeries) latest = { shot, placement };
    }

    const recovery = competition.config.timedTarget?.recovery;
    const procedure =
      context.phase === 'MATCH' && recovery?.procedure === 'QUALIFICATION'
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
