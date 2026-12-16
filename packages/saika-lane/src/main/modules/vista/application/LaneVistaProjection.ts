// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';

import {
  VISTA_EVENT_CODES,
  VISTA_PROTOCOL_VERSION,
  VistaDefinitionSchema,
  VistaSnapshotSchema,
  type VistaDefinition,
  type VistaSnapshot,
} from '@sasakiuri/saika-protocol/Vista';
import { canonicalJson } from '@sasakiuri/saika-rules';

import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { resolveCompetitionTargetMode } from '@/main/modules/competition/domain/CompetitionTargetModePolicy';
import { ALL_COMPETITION_TYPES } from '@/main/modules/competition/domain/competitionTypes';
import type { LaneInterruptionRecord } from '@/main/modules/competition-interruption/domain/LaneInterruptionRecord';
import type { Session } from '@/main/modules/session/domain/Session';
import { getDefaultTargetScoringProfile, getScoringGaugeProfile } from '@/shared/target';

/** Exact standard configuration matching prevents custom rules from masquerading as a supported event. */
export function laneVistaDefinition(competition: CompetitionState, session: Session): VistaDefinition | null {
  const standard = ALL_COMPETITION_TYPES.find(
    (candidate) =>
      candidate.discipline === session.discipline.value &&
      canonicalJson(candidate.config) === canonicalJson(competition.config),
  );
  if (!standard || !(VISTA_EVENT_CODES as readonly string[]).includes(standard.id)) return null;
  const profile = getDefaultTargetScoringProfile(session.discipline.value);
  const rifle = session.discipline.value.includes('RIFLE');
  const target = {
    profileId: profile.id,
    unit: 'mm' as const,
    origin: 'center' as const,
    xDirection: 'right' as const,
    yDirection: 'up' as const,
    rings: profile.ringLines.map((ring) => ({ score: ring.score, diameter: ring.radiusMm * 2 })),
    blackDiameter: (profile.ringLines.find((ring) => ring.score === (rifle ? 4 : 7))?.radiusMm ?? 0) * 2,
    outerDiameter: Math.max(...profile.ringLines.map((ring) => ring.radiusMm)) * 2,
    shotDiameter: getScoringGaugeProfile(profile.defaultScoringGaugeProfileId).diameterMm,
  };
  const fingerprint = createHash('sha256').update(canonicalJson({ standard, target })).digest('hex');
  return VistaDefinitionSchema.parse({
    id: standard.rulePackId ?? `JRSF-2026:${standard.id}`,
    fingerprint,
    eventCode: standard.id,
    name: standard.name,
    scoring: standard.config.acc,
    target,
    stages: standard.config.stages.map((stage) => ({
      name: stage.name,
      scored: stage.scored,
      seriesShots: stage.series.filter((series) => series.maxShots > 0).map((series) => series.maxShots),
    })),
  });
}

export interface LaneVistaShotContext {
  stage: number;
  series: number;
}

/**
 * The position each shot of a session recorded in the competition. Session groups stay ten shots wide, including
 * during five-shot and single-shot finals, so only the captured context proves a rule position; it also travels with
 * shots credited by an official decision and with sessions moved by a reserve transfer.
 */
export function laneVistaShotContexts(
  competitionId: string,
  session: Session,
): ReadonlyMap<string, LaneVistaShotContext> {
  const contexts = new Map<string, LaneVistaShotContext>();
  for (const shot of session.allShots) {
    const context = shot.competitionContext;
    if (context?.competitionId === competitionId)
      contexts.set(shot.id, { stage: context.stageIndex, series: context.seriesIndex });
  }
  return contexts;
}

export function projectLaneVista(input: {
  sourceId: string;
  competition: CompetitionState;
  session: Session;
  history: Array<{
    session: Session;
    stage: number;
    shotContexts: ReadonlyMap<string, LaneVistaShotContext>;
    shootOffSeries: ReadonlyMap<string, number>;
  }>;
  historyComplete: boolean;
  definition: VistaDefinition;
  generation: string;
  revision: number;
  laneName: string;
  clock: VistaSnapshot['clock'];
  interruption: LaneInterruptionRecord | null;
  shootOffSeries: number | null;
}): VistaSnapshot {
  const { competition, definition } = input;
  let sequence = 0;
  const shots = input.history.flatMap(({ session: historySession, shotContexts, shootOffSeries }) =>
    historySession.allShots.map((shot) => {
      const mode = shootOffSeries.has(shot.id)
        ? ('shoot-off' as const)
        : shot.mode.isMatch()
          ? ('match' as const)
          : ('sighting' as const);
      // Counting shots would shift every later series after a missed shot; see laneVistaShotContexts.
      const context = shotContexts.get(shot.id);
      return {
        id: shot.id,
        sequence: ++sequence,
        x: shot.impactPoint?.x ?? null,
        y: shot.impactPoint?.y ?? null,
        scoreX10: shot.score.value,
        mode,
        stage: context?.stage ?? null,
        series: context ? (shootOffSeries.get(shot.id) ?? context.series) : null,
        recorded: mode === 'match' || mode === 'shoot-off',
        corrected: false,
      };
    }),
  );
  const matchShots = shots.filter((shot) => shot.recorded && shot.mode === 'match');
  const unassignedMatchShots = matchShots.some((shot) => shot.stage === null || shot.series === null);
  // Totals add the x10 integer scores, as LaneScore does, and convert once.
  const seriesTotals = new Map<string, { stage: number; index: number; totalX10: number }>();
  for (const shot of matchShots) {
    if (shot.stage === null || shot.series === null) continue;
    const key = `${shot.stage}:${shot.series}`;
    const entry = seriesTotals.get(key) ?? { stage: shot.stage, index: shot.series, totalX10: 0 };
    entry.totalX10 += shot.scoreX10;
    seriesTotals.set(key, entry);
  }
  return VistaSnapshotSchema.parse({
    protocolVersion: VISTA_PROTOCOL_VERSION,
    sourceId: input.sourceId,
    subjectId: competition.id,
    generation: input.generation,
    revision: input.revision,
    capturedAt: Date.now(),
    label: `${input.laneName} · ${definition.name}`,
    phase: competition.phase,
    finished: competition.phase === 'FINISHED',
    definition,
    clock: input.clock,
    ranking: null,
    participants: [
      {
        id: input.sourceId,
        laneId: input.sourceId,
        laneName: input.laneName,
        name: null,
        affiliation: null,
        assignmentRevision: competition.id,
        status: competition.phase,
        total: matchShots.reduce((sum, shot) => sum + shot.scoreX10, 0) / 10,
        shotCount: matchShots.length,
        currentStage: competition.currentStageIndex,
        currentSeries: input.shootOffSeries ?? competition.currentSeriesIndex,
        mode:
          input.shootOffSeries !== null
            ? 'shoot-off'
            : resolveCompetitionTargetMode(competition, input.session.allShots, input.interruption).effective ===
                'MATCH'
              ? 'match'
              : 'sighting',
        series: [...seriesTotals.values()].map(({ stage, index, totalX10 }) => ({
          stage,
          index,
          total: unassignedMatchShots ? null : totalX10 / 10,
        })),
        shots: shots.map(({ scoreX10, ...shot }) => ({ ...shot, score: scoreX10 / 10 })),
        historyComplete: input.historyComplete && shots.every((shot) => shot.stage !== null && shot.series !== null),
        dataState: competition.phase === 'FINISHED' ? 'saved' : 'live',
        clock: input.clock,
      },
    ],
  });
}
