// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import {
  VISTA_EVENT_CODES,
  VISTA_PROTOCOL_VERSION,
  VistaDefinitionSchema,
  VistaSnapshotSchema,
  type VistaDefinition,
  type VistaSnapshot,
} from '@sasakiuri/saika-protocol/Vista';
import { canonicalJson, getDefaultTargetScoringProfile, targetFaceGeometry } from '@sasakiuri/saika-rules';

import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { resolveCompetitionTargetMode } from '@/main/modules/competition/domain/CompetitionTargetModePolicy';
import { ALL_COMPETITION_TYPES } from '@/main/modules/competition/domain/competitionTypes';
import type { LaneInterruptionRecord } from '@/main/modules/competition-interruption/domain/LaneInterruptionRecord';
import type { Session } from '@/main/modules/session/domain/Session';

import type { nextVistaRun } from './LaneVistaArchive';
import type { LaneVistaShotContext, VistaSessionHistory } from './LaneVistaHistory';
import { projectLaneVistaShots } from './LaneVistaShots';

// The same input may omit an optional field on one read and include it as undefined on the next.
export function sameVistaInput(left: object | null, right: object | null): boolean {
  return isDeepStrictEqual(left, right) || canonicalJson(left) === canonicalJson(right);
}

/** Exact standard configuration matching prevents custom rules from masquerading as a supported event. */
export function laneVistaDefinition(competition: CompetitionState, session: Session): VistaDefinition | null {
  const { config } = competition;
  const standard = ALL_COMPETITION_TYPES.find(
    (candidate) =>
      candidate.discipline === session.discipline.value &&
      candidate.config.name === config.name &&
      sameVistaInput(candidate.config, config),
  );
  if (!standard || !(VISTA_EVENT_CODES as readonly string[]).includes(standard.id)) return null;
  const target = targetFaceGeometry(getDefaultTargetScoringProfile(session.discipline.value).id);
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

export type { LaneVistaShotContext } from './LaneVistaHistory';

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

interface LaneVistaInput {
  sourceId: string;
  competition: CompetitionState;
  session: Session;
  history: VistaSessionHistory[];
  historyComplete: boolean;
  definition: VistaDefinition;
  laneName: string;
  clock: VistaSnapshot['clock'];
  interruption: LaneInterruptionRecord | null;
  shootOffSeries: number | null;
}

/** Completed runs retain their labels on a correction. A reset uses the current Lane settings. */
export function projectVistaRun(
  input: LaneVistaInput,
  run: ReturnType<typeof nextVistaRun>,
  previous: VistaSnapshot | undefined,
): VistaSnapshot {
  const completed = !run.reset && previous?.finished ? previous : null;
  const laneName =
    completed?.participants.find((participant) => participant.id === input.sourceId)?.laneName ?? input.laneName;
  const projected = projectLaneVista({ ...input, laneName, generation: run.generation, revision: run.revision });
  return {
    ...projected,
    subjectId: run.subjectId,
    label: completed?.label ?? `${projected.label} · Run ${run.incarnation + 1}`,
  };
}

export function projectLaneVista(input: LaneVistaInput & { generation: string; revision: number }): VistaSnapshot {
  const { competition, definition } = input;
  const summary = projectLaneVistaShots(input.history, input.historyComplete);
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
        total: summary.total,
        shotCount: summary.shotCount,
        currentStage: competition.currentStageIndex,
        currentSeries: input.shootOffSeries ?? competition.currentSeriesIndex,
        mode:
          input.shootOffSeries !== null
            ? 'shoot-off'
            : resolveCompetitionTargetMode(competition, input.session.allShots, input.interruption).effective ===
                'MATCH'
              ? 'match'
              : 'sighting',
        series: summary.series,
        shots: summary.shots,
        historyComplete: summary.historyComplete,
        dataState: competition.phase === 'FINISHED' ? 'saved' : 'live',
        clock: input.clock,
      },
    ],
  });
}
