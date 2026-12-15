// SPDX-License-Identifier: MIT
import { ISSF_2026_RULE_PACKS } from '@sasakiuri/saika-rules';
import type { VistaDefinition } from '@sasakiuri/saika-protocol/Vista';
import type { ParticipantRecord } from '@/main/modules/championship';
import type { CompetitionShotObservation, ICompetitionShotJournal } from '@/main/modules/mqtt';
import type { EventResultLink } from '@/main/modules/results';
import { directorVistaDefinition } from '@/main/modules/vista/application/directorVistaDefinition';
import type { VistaProjectionReaders } from '@/main/modules/vista/application/VistaSnapshotProjector';
import { VistaSourceHistory, type VistaRecordSources } from '@/main/modules/vista/application/VistaSourceHistory';
import type {
  Competition,
  Lane,
  SavedSource,
  VistaOperations,
} from '@/main/modules/vista/application/VistaSourceModel';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import { BP60 } from '@/shared/competitionTypes/definitions/BP60';
import { BP60_FINAL } from '@/shared/competitionTypes/definitions/BP60_FINAL';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { BR60S_FINAL } from '@/shared/competitionTypes/definitions/BR60S_FINAL';
import { competitionTypeFromRulePack } from '@/shared/competitionTypes/fromRulePack';
import { IssfStandardStrategy } from '@/shared/competitionTypes/strategies/IssfStandardStrategy';

// Hand-built Vista projection inputs: fixed IDs and times, a saved source, its Lanes and journal shots, and
// in-memory projection readers.

export const competitionId = 'c0ffee00-0000-4000-8000-000000000001';
export const startedAt = '2026-09-11T00:00:00.000Z';
/** The ISO time `seconds` after the competition start. */
export const at = (seconds: number) => new Date(Date.parse(startedAt) + seconds * 1000).toISOString();
/** When the competition, its Lanes and its stage timer were published. */
export const publishedAt = at(1);
const numbered = (prefix: string, value: number) => `${prefix}-0000-4000-8000-${String(value).padStart(12, '0')}`;
export const laneId = (lane: number) => numbered('a0000000', lane);
export const sessionId = (lane: number) => numbered('b0000000', lane);
export const athleteId = (lane: number) => `athlete-${lane}`;
export const shotId = (lane: number, shot: number) => `lane-${lane}-shot-${shot}`;

/** The standard Vista definitions, registered as Director registers them. */
export function vistaRegistry(): CompetitionTypeRegistry {
  const registry = new CompetitionTypeRegistry();
  registry.registerStrategy(new IssfStandardStrategy());
  for (const definition of [BR60S, BR60S_FINAL, BP60, BP60_FINAL]) registry.register(definition);
  for (const pack of ISSF_2026_RULE_PACKS)
    registry.register(
      competitionTypeFromRulePack(pack, {
        includeTeamResults: pack.round !== 'FINAL' || pack.capabilities.team !== undefined,
      }),
    );
  return registry;
}

/** A running competition of the event code whose stage timer started when it was published. */
export function vistaCompetition(registry: CompetitionTypeRegistry, eventCode: string, laneIds: string[]): Competition {
  const definition = registry.get(eventCode);
  return {
    competitionId,
    competitionTypeId: eventCode,
    competitionTypeName: definition.name,
    discipline: definition.laneProtocol!.discipline,
    roundName: definition.config.name,
    competitionUnit: 'INDIVIDUAL',
    ...(definition.rulePackIdentity
      ? {
          definitionBinding: {
            protocolVersion: 1,
            compatibilityMode: 'REQUIRED',
            rulePack: definition.rulePackIdentity,
          } as const,
        }
      : {}),
    acc: definition.laneProtocol!.acc,
    phase: 'MATCH',
    shotsPerSeries: 10,
    totalSeries: 6,
    totalShots: 60,
    laneIds,
    startedAt: publishedAt,
    finishedAt: null,
    activeTimer: {
      timerScope: 'STAGE',
      timerStartAt: publishedAt,
      timerDurationSeconds: 2700,
      stageIndex: 1,
      seriesIndex: null,
    },
    publishedAt,
  };
}

export function vistaDefinition(registry: CompetitionTypeRegistry, eventCode: string): VistaDefinition {
  return directorVistaDefinition(vistaCompetition(registry, eventCode, []), registry);
}

/** The scored shot positions of the definition in firing order. */
export function shotPositions(definition: VistaDefinition) {
  return definition.stages.flatMap((stage, stageIndex) =>
    stage.scored
      ? stage.seriesShots.flatMap((shots, seriesIndex) =>
          Array.from({ length: shots }, (_, shot) => ({ stageIndex, seriesIndex, shotNumberInSeries: shot + 1 })),
        )
      : [],
  );
}

/**
 * Lane `lane` in its own session, with athlete `athlete-<lane>`, after it recorded `scoresX10` in firing order. Its
 * current series is the series of its last shot (the first scored series before any shot).
 */
export function vistaLane(definition: VistaDefinition, lane: number, scoresX10: readonly number[] = []): Lane {
  const positions = shotPositions(definition).slice(0, scoresX10.length);
  const last = positions.at(-1) ?? {
    stageIndex: definition.stages.findIndex((stage) => stage.scored),
    seriesIndex: 0,
    shotNumberInSeries: 0,
  };
  const stage = definition.stages[last.stageIndex]!;
  const sum = (scores: readonly number[]) => scores.reduce((total, score) => total + score, 0);
  const scoresOf = (stageIndex: number, seriesIndex?: number) =>
    scoresX10.filter(
      (_, index) =>
        positions[index]!.stageIndex === stageIndex &&
        (seriesIndex === undefined || positions[index]!.seriesIndex === seriesIndex),
    );
  return {
    laneId: laneId(lane),
    laneAlias: `Lane ${lane}`,
    firingPointNumber: lane,
    hardware: null,
    competitionState: {
      competitionId,
      laneId: laneId(lane),
      sessionId: sessionId(lane),
      phase: 'MATCH',
      currentStage: { index: last.stageIndex, name: stage.name, scored: true, totalSeries: stage.seriesShots.length },
      currentSeries: {
        index: last.seriesIndex,
        shotsRecorded: last.shotNumberInSeries,
        maxShots: stage.seriesShots[last.seriesIndex]!,
      },
      publishedAt,
    },
    assignment: {
      competitionId,
      laneId: laneId(lane),
      athlete: { id: athleteId(lane), name: `Athlete ${lane}`, startNumber: lane },
      assignedAt: startedAt,
      publishedAt: startedAt,
    },
    score: {
      competitionId,
      laneId: laneId(lane),
      sessionId: sessionId(lane),
      totalScoreX10: sum(scoresX10),
      totalShotCount: scoresX10.length,
      acc: definition.scoring,
      stages: definition.stages.flatMap((stageDefinition, stageIndex) => {
        const series = stageDefinition.seriesShots.flatMap((shots, seriesIndex) => {
          const recorded = scoresOf(stageIndex, seriesIndex);
          return recorded.length
            ? [{ seriesIndex, shots: recorded, seriesTotalX10: sum(recorded), isComplete: recorded.length === shots }]
            : [];
        });
        return series.length
          ? [{ stageIndex, stageName: stageDefinition.name, stageTotalX10: sum(scoresOf(stageIndex)), series }]
          : [];
      }),
      publishedAt,
    },
    lastRawShot: null,
    lastCompetitionShot: null,
    lastSeenAt: publishedAt,
  };
}

/**
 * The journal observation of shot `shot` of Lane `lane` in its own session: a recorded match shot in the first
 * series, fired and published `shot` seconds after the stage timer started.
 */
export function shotObservation(
  definition: VistaDefinition,
  lane: number,
  shot: number,
  overrides: Partial<CompetitionShotObservation> = {},
): CompetitionShotObservation {
  const time = new Date(Date.parse(publishedAt) + shot * 1000);
  const score = overrides.effectiveScoreX10 ?? 100;
  return {
    id: `${overrides.shotId ?? shotId(lane, shot)}@${(overrides.publishedAt ?? time).toISOString()}`,
    competitionId,
    laneId: laneId(lane),
    sessionId: sessionId(lane),
    shotId: shotId(lane, shot),
    sourceObservationId: null,
    x: 1.5,
    y: -2,
    legacyRawScoreX10: score,
    deviceScoreX10: score,
    calculatedScoreX10: score,
    calculatedScoreAvailable: true,
    effectiveScoreX10: score,
    targetProfileId: definition.target.profileId,
    scoringGaugeProfileId: null,
    innerTen: false,
    mode: 'MATCH',
    firedAt: time,
    receivedAt: time,
    stageIndex: 1,
    scored: true,
    seriesIndex: 0,
    shotNumberInSeries: shot,
    isRecorded: true,
    isReplay: false,
    publishedAt: time,
    observedAt: time,
    payloadJson: '{}',
    ...overrides,
  };
}

/** The journal observations of the shots vistaLane(definition, lane, scoresX10) recorded. */
export function laneShots(
  definition: VistaDefinition,
  lane: number,
  scoresX10: readonly number[],
): CompetitionShotObservation[] {
  return shotPositions(definition)
    .slice(0, scoresX10.length)
    .map((position, index) =>
      shotObservation(definition, lane, index + 1, { ...position, effectiveScoreX10: scoresX10[index]! }),
    );
}

/** A connected, confirmed source of the Lanes, each observed from the start of its session. */
export function savedSource(
  registry: CompetitionTypeRegistry,
  eventCode: string,
  lanes: Lane[],
  overrides: Partial<SavedSource> = {},
): SavedSource {
  const competition = vistaCompetition(
    registry,
    eventCode,
    lanes.map((lane) => lane.laneId),
  );
  const sessions = [...new Set(lanes.flatMap((lane) => lane.competitionState?.sessionId ?? []))];
  return {
    upstreamConnected: true,
    confirmedLaneIds: lanes.map((lane) => lane.laneId),
    resetCommandId: null,
    sessionHistory: Object.fromEntries(sessions.map((session) => [session, [session]])),
    observedSeriesCounts: {},
    shotWindows: {},
    frozenShotIds: null,
    frozenOperations: null,
    excludedResultIds: [],
    competition,
    lanes,
    observedFromStart: sessions,
    definition: directorVistaDefinition(competition, registry),
    reason: null,
    eventId: null,
    eventName: null,
    championship: null,
    relay: null,
    ...overrides,
  };
}

/** Finishes the competition at `finishedAt`; each Lane's finish snapshot is the one its score carries. */
export function finish(source: SavedSource, finishedAt: string): void {
  source.competition.phase = 'MATCH_COMPLETE';
  source.competition.finishedAt = finishedAt;
  source.competition.publishedAt = finishedAt;
  for (const [index, lane] of source.lanes.entries()) {
    const command = numbered('f0000000', index + 1);
    lane.competitionState!.phase = 'FINISHED';
    lane.competitionState!.finalSnapshotCommandId = command;
    lane.score!.finalSnapshotCommandId = command;
  }
}

/** No reserve transfers, Final decisions or shoot-off. */
export function noOperations(): VistaOperations {
  return { completedTransfers: [], decisions: [], shootOff: null, shootOffShots: [] };
}

/** A Final decision that eliminates Lane `lane` at `rank` after shot `afterShot`. */
export function finalDecision(
  lane: number,
  rank: number,
  afterShot: number,
  commandCompleted: boolean,
): VistaOperations['decisions'][number] {
  return {
    id: numbered('d0000000', rank * 100 + afterShot),
    competitionId,
    eventId: null,
    competitionTypeId: 'BR60S_FINAL',
    participantCount: 8,
    afterShot,
    rank,
    selectedLaneId: laneId(lane),
    scoreSnapshot: [],
    tiedLaneIds: [],
    resolution: 'CLEAR_LOWEST',
    resolutionStatement: null,
    officialName: 'Official',
    ruleReference: 'Final',
    recordedAt: publishedAt,
    voided: false,
    commandCompleted,
    commandAttempts: [],
  };
}

/** The shoot-off projection of round `iteration` between the eligible Lanes. */
export function shootOff(
  iteration: number,
  eligibleLanes: number[],
  status: 'ACTIVE' | 'AWAITING_RESOLUTION' = 'ACTIVE',
): NonNullable<VistaOperations['shootOff']> {
  return {
    iteration,
    checkpointStepId: 'checkpoint',
    eligibleLaneIds: eligibleLanes.map(laneId),
    units: [],
    shotsPerLane: 1,
    status,
    steps: [],
    currentStep: null,
    shots: [],
  };
}

/** The shoot-off shot `shoot-off-<lane>-<iteration>` of Lane `lane` in round `iteration`. */
export function shootOffShot(
  lane: number,
  iteration: number,
  scoreX10: number,
): VistaOperations['shootOffShots'][number] {
  return {
    id: `run-shot-${lane}-${iteration}`,
    runId: 'run',
    iteration,
    laneId: laneId(lane),
    shotId: `shoot-off-${lane}-${iteration}`,
    scoreX10,
    sourceScoreX10: scoreX10,
    x: 1,
    y: 2,
    firedAt: publishedAt,
    observedAt: publishedAt,
  };
}

/** The transfer of athlete `athlete-<athlete>` and session `athlete` from Lane `from` to Lane `to`. */
export function completedTransfer(
  from: number,
  to: number,
  athlete: number,
): VistaOperations['completedTransfers'][number] {
  return {
    id: `transfer-${from}-${to}`,
    competitionId,
    sourceLaneId: laneId(from),
    destinationLaneId: laneId(to),
    officialName: 'Official',
    statement: 'Target replacement',
    sessionId: sessionId(athlete),
    athleteId: athleteId(athlete),
  };
}

// observations() reads only the journal; a projection test reads no other record source through the history.
const journalOnly = new Proxy({} as VistaRecordSources, {
  get: (_, name) => {
    throw new Error(`A Vista projection test does not read ${String(name)} records`);
  },
});

/**
 * In-memory VistaProjectionReaders. The journal is scoped to a source by VistaSourceHistory's own shot window and
 * frozen shot filter; operations, registrations, result links and the clock are the values a test sets.
 */
export class InMemoryVistaReaders implements VistaProjectionReaders {
  readonly journal: CompetitionShotObservation[] = [];
  readonly registrations = new Map<string, ParticipantRecord>();
  links: EventResultLink[] = [];
  currentOperations: VistaOperations = noOperations();
  time = Date.parse(publishedAt);
  readonly now = (): number => this.time;
  private readonly history: VistaSourceHistory;

  constructor(readonly registry: CompetitionTypeRegistry) {
    const journal: ICompetitionShotJournal = {
      append: (observation) => {
        this.journal.push(observation);
      },
      findByCompetition: (id) => this.journal.filter((observation) => observation.competitionId === id),
    };
    this.history = new VistaSourceHistory(journalOnly, registry, journal, this.now);
  }

  observations(source: SavedSource): CompetitionShotObservation[] {
    return this.history.observations(source);
  }

  operations(): VistaOperations {
    return this.currentOperations;
  }

  participant(id: string): ParticipantRecord | null {
    return this.registrations.get(id) ?? null;
  }

  resultLinks(source: SavedSource): EventResultLink[] {
    return source.eventId ? this.links : [];
  }

  /** Registers athlete `athlete-<lane>` as `Athlete <lane>` of `Club <lane>`, competing unless overridden. */
  register(lane: number, registration: Partial<ParticipantRecord> = {}): void {
    this.registrations.set(athleteId(lane), {
      id: athleteId(lane),
      eventId: 'event-1',
      playerName: `Athlete ${lane}`,
      affiliation: `Club ${lane}`,
      entryStatus: 'COMPETING',
      ...registration,
    });
  }

  /** Links result `result-<lane>`, filed from Lane `lane` of this competition, to athlete `athlete-<lane>`. */
  link(lane: number): void {
    this.links.push({
      id: `result-${lane}`,
      participantId: athleteId(lane),
      sourceCompetitionId: competitionId,
      sourceLaneId: laneId(lane),
      relayNumber: 1,
    });
  }
}
