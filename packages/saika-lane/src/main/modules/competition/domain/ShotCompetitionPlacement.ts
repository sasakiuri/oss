// SPDX-License-Identifier: Apache-2.0

import type { Shot } from '@/main/modules/session/domain/Shot';

import type { RoundConfig } from './CompetitionTypeDefinition';

export interface CompetitionShotPlacement {
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly shotNumberInSeries: number;
}

type Competition = { id: string; config: RoundConfig };
type Mode = Shot['mode']['value'];

function seriesKey(stageIndex: number, seriesIndex: number, mode: Mode): string {
  return `${stageIndex}:${seriesIndex}:${mode}`;
}

interface SeriesHistory {
  shots: Shot[];
  ordinals: Map<string, number>;
}

/** Index one session snapshot. Validate only the shots requested by the caller, in request order. */
export class CompetitionShotHistory {
  private readonly groups = new Map<string, SeriesHistory>();

  constructor(
    private readonly competition: Competition,
    shots: readonly Shot[],
  ) {
    for (const shot of shots) {
      const context = shot.competitionContext;
      if (!context || context.competitionId !== competition.id) continue;
      const key = seriesKey(context.stageIndex, context.seriesIndex, shot.mode.value);
      let group = this.groups.get(key);
      if (!group) {
        group = { shots: [], ordinals: new Map() };
        this.groups.set(key, group);
      }
      group.shots.push(shot);
    }
    for (const { shots: group, ordinals } of this.groups.values()) {
      group.sort((left, right) => left.shotNumber - right.shotNumber);
      group.forEach(({ id }, index) => {
        if (!ordinals.has(id)) ordinals.set(id, index + 1);
      });
    }
  }

  series(stageIndex: number, seriesIndex: number, mode: Mode): readonly Shot[] {
    return this.groups.get(seriesKey(stageIndex, seriesIndex, mode))?.shots ?? [];
  }

  placement(shot: Shot): CompetitionShotPlacement {
    const context = shot.competitionContext;
    if (!context || context.competitionId !== this.competition.id) {
      throw new Error(`Shot ${shot.id} has no verified placement in competition ${this.competition.id}`);
    }
    const { stageIndex, seriesIndex } = context;
    const stage = this.competition.config.stages[stageIndex];
    if (!stage?.series[seriesIndex]) throw new Error(`Shot ${shot.id} has invalid competition coordinates`);
    const shotNumberInSeries = this.groups
      .get(seriesKey(stageIndex, seriesIndex, shot.mode.value))
      ?.ordinals.get(shot.id);
    if (shotNumberInSeries === undefined) throw new Error(`Shot ${shot.id} is absent from its session history`);
    return { stageIndex, seriesIndex, shotNumberInSeries };
  }
}

export function resolveCompetitionShotPlacement(
  shot: Shot,
  allShots: readonly Shot[],
  competition: Competition,
): CompetitionShotPlacement {
  return new CompetitionShotHistory(competition, allShots).placement(shot);
}
