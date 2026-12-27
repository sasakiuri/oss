import { snapshotOf } from '../../helpers/resultListSnapshot';
import type { ResultDisplayProjection } from '@/main/modules/results';
import { createResultStorage } from '@/main/composition/createResultStorage';
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { ISSF_2026_RULE_PACKS } from '@sasakiuri/saika-rules';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { EventId, ParticipantId } from '@/main/modules/championship';
import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';
import { SqliteParticipantRepository } from '@/main/modules/championship/infra/SqliteParticipantRepository';
import { SqliteFinalControlRepository } from '@/main/modules/final-control/infra/SqliteFinalControlRepository';
import { SqliteFinalOperationRepository } from '@/main/modules/final-operations/infra/SqliteFinalOperationRepository';
import { SqliteFinalPlacementReviewRepository } from '@/main/modules/final-placement-review/infra/SqliteFinalPlacementReviewRepository';
import { type CompetitionShotObservation } from '@/main/modules/mqtt';
import { SqliteCompetitionShotJournal } from '@/main/modules/mqtt/infra/SqliteCompetitionShotJournal';
import { SqliteReserveTransferRepository } from '@/main/modules/reserve-lane-transfers/infra/SqliteReserveTransferRepository';
import type { IResultBoardSource } from '@/main/modules/result-publication/application/ResultBoardSnapshotService';
import { ResultBoardSnapshotService } from '@/main/modules/result-publication';
import {
  Result,
  ResultId,
  QualificationResultsReader,
  FinalResultsReader,
  qualificationCorrectionBasis,
  qualificationSeriesLayout,
  finalCorrectionBasis,
} from '@/main/modules/results';

import { SqliteFinalResultRepository } from '@/main/modules/results/infra/SqliteFinalResultRepository';
import { FinalResult } from '@/main/modules/results/domain/FinalResult';
import { FinalResultId } from '@/main/modules/results/domain/FinalResultId';
import { ScoreCorrectionService } from '@/main/modules/score-corrections';
import { SqliteScoreCorrectionRepository } from '@/main/modules/score-corrections/infra/SqliteScoreCorrectionRepository';
import type { ScoreCorrectionChange } from '@/main/modules/score-corrections/domain/ScoreCorrection';
import { SqliteScoringDecisionRepository } from '@/main/modules/scoring-decisions/infra/SqliteScoringDecisionRepository';
import { vistaDigest } from '@/main/modules/vista/application/directorVistaDefinition';
import { DirectorVistaSource } from '@/main/modules/vista/application/DirectorVistaSource';
import { SqliteVistaSourceStore } from '@/main/modules/vista/infra/SqliteVistaSourceStore';
import { sha256Json } from '@/main/domain/sha256Json';
import { CompetitionTypeRegistry, getMatchSeriesShotCounts } from '@/shared/competitionTypes';
import { BP60 } from '@/shared/competitionTypes/definitions/BP60';
import { BP60_FINAL } from '@/shared/competitionTypes/definitions/BP60_FINAL';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { BR60S_FINAL } from '@/shared/competitionTypes/definitions/BR60S_FINAL';
import { competitionTypeFromRulePack } from '@/shared/competitionTypes/fromRulePack';
import { IssfStandardStrategy } from '@/shared/competitionTypes/strategies/IssfStandardStrategy';
import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts';
import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';
import { type ReserveLaneTransferBundle } from '@sasakiuri/saika-protocol/ReserveLaneTransfer';
import { migratedDatabase, seedChampionship, seedEvent, seedParticipant } from '../database';
import { eventsOf } from '../eventDefinitions';
import { noQualificationScoreOverlays, noResultClassificationOverlays } from '../resultCollaborators';

export const competitionId = randomUUID();
export const laneId = randomUUID();
export const sessionId = randomUUID();
export const participantId = randomUUID();
export const eventId = randomUUID();
export const championshipId = randomUUID();
export const startedAt = '2026-09-11T00:00:00.000Z';
export const publishedAt = '2026-09-11T00:00:01.000Z';
export const identity = {
  protocolVersion: 1 as const,
  sourceId: 'director-test',
  bootId: 'boot',
  kind: 'director' as const,
  name: 'Director',
};

export function vistaRecordSources(database: Database.Database) {
  return {
    finalOperations: new SqliteFinalOperationRepository(database),
    finalControls: new SqliteFinalControlRepository(database),
    reserveTransfers: new SqliteReserveTransferRepository(database),
    results: createResultStorage(database).eventResultRows,
    championships: new SqliteChampionshipRecordReader(database),
  };
}
export function control(registry: CompetitionTypeRegistry, eventCode = 'BR60S'): MqttControlSnapshotDto {
  const definition = registry.get(eventCode);
  return {
    connected: true,
    brokerUrl: 'mqtt://localhost:1883',
    activeCompetitionId: competitionId,
    lastCommand: null,
    competitions: [
      {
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
        phase: 'NOT_STARTED',
        shotsPerSeries: 10,
        totalSeries: 6,
        totalShots: 60,
        laneIds: [laneId],
        startedAt: null,
        finishedAt: null,
        publishedAt: startedAt,
      },
    ],
    lanes: [
      {
        laneId,
        laneAlias: 'Lane 1',
        firingPointNumber: 1,
        hardware: null,
        competitionState: {
          competitionId,
          laneId,
          sessionId,
          phase: 'READY',
          currentStage: { index: 0, name: 'Preparation', scored: false, totalSeries: 1 },
          currentSeries: { index: 0, shotsRecorded: 0, maxShots: 0 },
          publishedAt: startedAt,
        },
        assignment: {
          competitionId,
          laneId,
          athlete: { id: participantId, name: 'Athlete', startNumber: 1 },
          assignedAt: startedAt,
          publishedAt: startedAt,
        },
        score: {
          competitionId,
          laneId,
          sessionId,
          totalScoreX10: 0,
          totalShotCount: 0,
          acc: definition.laneProtocol!.acc,
          stages: [],
          publishedAt: startedAt,
        },
        lastRawShot: null,
        lastCompetitionShot: null,
        lastSeenAt: startedAt,
      },
    ],
  };
}
export function shot(): CompetitionShotObservation {
  return {
    id: randomUUID(),
    competitionId,
    laneId,
    sessionId,
    shotId: randomUUID(),
    sourceObservationId: null,
    x: 1.5,
    y: -2,
    legacyRawScoreX10: 104,
    deviceScoreX10: 104,
    calculatedScoreX10: 104,
    calculatedScoreAvailable: true,
    effectiveScoreX10: 104,
    targetProfileId: 'JRSF_BEAM_RIFLE_10M',
    scoringGaugeProfileId: 'JRSF_BEAM_RIFLE_VIRTUAL_6_00',
    innerTen: true,
    mode: 'MATCH',
    firedAt: new Date(publishedAt),
    receivedAt: new Date(publishedAt),
    stageIndex: 1,
    scored: true,
    seriesIndex: 0,
    shotNumberInSeries: 1,
    isRecorded: true,
    isReplay: false,
    publishedAt: new Date(publishedAt),
    observedAt: new Date(publishedAt),
    payloadJson: '{}',
  };
}
export function fire(snapshot: MqttControlSnapshotDto) {
  const competition = snapshot.competitions[0]!;
  competition.phase = 'MATCH';
  competition.startedAt = publishedAt;
  competition.publishedAt = publishedAt;
  competition.activeTimer = {
    timerScope: 'STAGE',
    timerStartAt: publishedAt,
    timerDurationSeconds: 2700,
    stageIndex: 1,
    seriesIndex: null,
  };
  const lane = snapshot.lanes[0]!;
  lane.competitionState = {
    ...lane.competitionState!,
    phase: 'MATCH',
    currentStage: { index: 1, name: 'Match', scored: true, totalSeries: 6 },
    currentSeries: { index: 0, shotsRecorded: 1, maxShots: 10 },
    publishedAt,
  };
  lane.score = {
    ...lane.score!,
    totalShotCount: 1,
    totalScoreX10: 104,
    stages: [
      {
        stageIndex: 1,
        stageName: 'Match',
        stageTotalX10: 104,
        series: [{ seriesIndex: 0, shots: [104], seriesTotalX10: 104, isComplete: false }],
      },
    ],
    publishedAt,
  };
}

/**
 * Every catalog and snapshot a scenario reads is pinned as exact JSON. Generated UUIDs and SHA-256 digests are
 * replaced by their order of first appearance, so equal values stay equal and the rest of the JSON is exact.
 */
const vistaOutputs: unknown[] = [];
function canonicalVistaOutput(value: unknown): unknown {
  const placeholders = new Map<string, string>();
  const prefixes = new Map<string, string>();
  const json = JSON.stringify(value, null, 2)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{64}/g, (match) => {
      if (!placeholders.has(match)) {
        const placeholder = `<${match.length === 64 ? 'digest' : 'uuid'}-${placeholders.size + 1}>`;
        placeholders.set(match, placeholder);
        if (match.length !== 64) prefixes.set(match.slice(0, 8), `${placeholder.slice(0, -1)}:8>`);
      }
      return placeholders.get(match)!;
    })
    // Labels show the first eight characters of competition and reset command IDs.
    .replace(/\b[0-9a-f]{8}\b/g, (match) => prefixes.get(match) ?? match);
  return JSON.parse(json);
}

/**
 * One test's Director database, shot journal and Vista source, with the shared scenario helpers. Every catalog
 * and snapshot the test reads, and the saved rows it leaves, are pinned by the caller file's snapshot.
 * Call it inside the describe block, before the tests.
 */
export function useDirectorVistaFixture() {
  let db: Database.Database;
  let registry: CompetitionTypeRegistry;
  let journal: SqliteCompetitionShotJournal;
  let source: DirectorVistaSource;
  let checkedAt: number;
  const boardsForVista = {
    read: (id: string, scope: 'QUALIFICATION' | 'FINAL') => ({ board: board(id, scope), display: [] }),
  };
  const board = vi.fn<(event: string, scope: 'QUALIFICATION' | 'FINAL') => ResultBoardSnapshotDto>();
  beforeEach(() => {
    vistaOutputs.length = 0;
    const catalog = DirectorVistaSource.prototype.catalog;
    const snapshot = DirectorVistaSource.prototype.snapshot;
    vi.spyOn(DirectorVistaSource.prototype, 'catalog').mockImplementation(function (this: DirectorVistaSource) {
      const value = catalog.call(this);
      vistaOutputs.push({ catalog: value });
      return value;
    });
    vi.spyOn(DirectorVistaSource.prototype, 'snapshot').mockImplementation(async function (
      this: DirectorVistaSource,
      subjectId: string,
    ) {
      try {
        const value = await snapshot.call(this, subjectId);
        vistaOutputs.push({ snapshot: value });
        return value;
      } catch (error) {
        vistaOutputs.push({ snapshotError: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    });
  });
  beforeEach(() => {
    db = migratedDatabase();
    registry = new CompetitionTypeRegistry();
    registry.registerStrategy(new IssfStandardStrategy());
    for (const definition of [BR60S, BR60S_FINAL, BP60, BP60_FINAL]) registry.register(definition);
    for (const pack of ISSF_2026_RULE_PACKS)
      registry.register(
        competitionTypeFromRulePack(pack, {
          includeTeamResults: pack.round !== 'FINAL' || pack.capabilities.team !== undefined,
        }),
      );
    journal = new SqliteCompetitionShotJournal(db);
    checkedAt = Date.parse(publishedAt);
    board.mockReset();
    board.mockImplementation((_, scope) => ({
      eventId,
      resultScope: scope,
      snapshotRevision: 'draft',
      checkedAt: publishedAt,
      state: 'DRAFT',
      postedAt: null,
      protestEndsAt: null,
      results: [],
    }));
    source = new DirectorVistaSource(
      new SqliteVistaSourceStore(db),
      vistaRecordSources(db),
      registry,
      journal,
      boardsForVista,
      identity,
      () => checkedAt,
    );
  });
  // After hooks run in reverse order: the saved rows are recorded before the outputs are pinned.
  afterEach(() => {
    // Restore the prototype before a failed comparison can leave the next test wrapping its own spy.
    vi.restoreAllMocks();
    // The full JSON runs to megabytes, so each output is pinned by the SHA-256 of its canonical JSON.
    const outputs = canonicalVistaOutput(vistaOutputs) as Record<string, unknown>[];
    expect(
      outputs.map((output) =>
        'snapshotError' in output
          ? output
          : Object.fromEntries(Object.entries(output).map(([kind, value]) => [kind, sha256Json(value)])),
      ),
    ).toMatchSnapshot();
  });
  afterEach(() => {
    // The saved sources and snapshots are read back by later Director versions.
    if (db.open)
      vistaOutputs.push({
        rows: db
          .prepare('SELECT id, source_json, snapshot_json, revision FROM vista_competition_sources ORDER BY rowid')
          .all(),
      });
    db.close();
  });

  function seedQualificationEvent(eventCode = 'BR60S') {
    seedChampionship(db, { id: championshipId, name: 'Championship', date: '2026-09-11', venue: 'Range' });
    seedEvent(db, {
      id: eventId,
      championship_id: championshipId,
      name: 'Event',
      event_type: eventCode,
      round: 'Qualification',
    });
    seedParticipant(db, { id: participantId, event_id: eventId, player_name: 'Athlete' });
  }

  function officialSource(eventCode = 'BP60', laneCount = 1, recordedShotCount = Infinity) {
    seedQualificationEvent(eventCode);
    const definition = registry.get(eventCode);
    const final = eventCode.endsWith('_FINAL');
    const snapshot = control(registry, eventCode);
    const resultRepository = createResultStorage(db).resultRepository;
    const finalRepository = new SqliteFinalResultRepository(db);
    const ids: string[] = [];
    const observations: CompetitionShotObservation[][] = [];
    for (let index = 1; index < laneCount; index++) {
      const lane = structuredClone(snapshot.lanes[0]!);
      lane.laneId = randomUUID();
      lane.competitionState!.laneId = lane.laneId;
      lane.competitionState!.sessionId = randomUUID();
      lane.assignment!.laneId = lane.laneId;
      lane.assignment!.athlete!.id = randomUUID();
      lane.assignment!.athlete!.name = `Athlete ${index}`;
      lane.score!.laneId = lane.laneId;
      lane.score!.sessionId = lane.competitionState!.sessionId;
      snapshot.competitions[0]!.laneIds.push(lane.laneId);
      snapshot.lanes.push(lane);
      seedParticipant(db, {
        id: lane.assignment!.athlete!.id,
        event_id: eventId,
        player_name: lane.assignment!.athlete!.name,
      });
    }
    source.observe(snapshot);
    const positions = definition.config.stages.flatMap((stage, stageIndex) =>
      stage.type === 'match'
        ? stage.series.flatMap((series, seriesIndex) =>
            Array.from({ length: series.shots }, (_, shotIndex) => ({
              stageIndex,
              seriesIndex,
              shotNumberInSeries: shotIndex + 1,
            })),
          )
        : [],
    );
    for (const [index, lane] of snapshot.lanes.entries()) {
      const shots = positions.slice(0, recordedShotCount).map((position, shotIndex) => ({
        ...shot(),
        ...position,
        laneId: lane.laneId,
        sessionId: lane.competitionState!.sessionId,
        effectiveScoreX10: 100,
        calculatedScoreX10: 104,
        deviceScoreX10: 104,
        targetProfileId: eventCode.startsWith('BP') ? 'JRSF_BEAM_PISTOL_10M' : 'JRSF_BEAM_RIFLE_10M',
        innerTen: index === 1 && shotIndex === 0,
      }));
      observations.push(shots);
      shots.forEach((entry) => journal.append(entry));
      const state = lane.competitionState!;
      const last = positions[shots.length - 1]!;
      state.phase = 'FINISHED';
      state.finalSnapshotCommandId = randomUUID();
      state.currentStage = {
        index: last.stageIndex,
        name: definition.config.stages[last.stageIndex]!.name,
        scored: true,
        totalSeries: definition.config.stages[last.stageIndex]!.series.length,
      };
      state.currentSeries = {
        index: last.seriesIndex,
        maxShots: definition.config.stages[last.stageIndex]!.series[last.seriesIndex]!.shots,
        shotsRecorded: last.shotNumberInSeries,
      };
      state.publishedAt = publishedAt;
      lane.score!.finalSnapshotCommandId = state.finalSnapshotCommandId;
      lane.score!.totalShotCount = shots.length;
      lane.score!.totalScoreX10 = shots.length * 100;
      lane.score!.publishedAt = publishedAt;
      lane.score!.stages = definition.config.stages.flatMap((stage, stageIndex) =>
        stage.type === 'match'
          ? [
              {
                stageIndex,
                stageName: stage.name,
                stageTotalX10: shots.filter((entry) => entry.stageIndex === stageIndex).length * 100,
                series: stage.series.flatMap((series, seriesIndex) => {
                  const recorded = shots.filter(
                    (entry) => entry.stageIndex === stageIndex && entry.seriesIndex === seriesIndex,
                  );
                  return recorded.length
                    ? [
                        {
                          seriesIndex,
                          shots: recorded.map(() => 100),
                          seriesTotalX10: recorded.length * 100,
                          isComplete: recorded.length === series.shots,
                        },
                      ]
                    : [];
                }),
              },
            ]
          : [],
      );
      const id = randomUUID();
      ids.push(id);
      if (final)
        finalRepository.save(
          FinalResult.reconstruct({
            id: FinalResultId.create(id),
            eventId: EventId.create(eventId),
            participantId: ParticipantId.create(lane.assignment!.athlete!.id),
            playerName: lane.assignment!.athlete!.name,
            affiliation: '',
            firingPointNumber: index + 1,
            stage1Shots: Array<number>(10).fill(10),
            stage1Total: 100,
            stage2Shots: Array<number>(14).fill(10),
            stage2Total: 140,
            totalScore: 240,
            finalRank: index + 1,
            remarks: '',
            status: 'finished',
          }),
          competitionId,
        );
      else
        resultRepository.save(
          Result.create({
            id: ResultId.create(id),
            eventId: EventId.create(eventId),
            participantId: ParticipantId.create(lane.assignment!.athlete!.id),
            playerName: lane.assignment!.athlete!.name,
            affiliation: '',
            totalScore: shots.length * 10,
            seriesScores: Array.from(
              { length: 6 },
              (_, seriesIndex) => Math.max(0, Math.min(10, shots.length - seriesIndex * 10)) * 10,
            ),
            shots: Array.from({ length: 60 }, (_, shotIndex) => (shotIndex < shots.length ? 10 : 0)),
            relayNumber: 1,
            status: 'confirmed',
            format: definition.resultFormat,
            sourceCompetitionId: competitionId,
            familyName: lane.assignment!.athlete!.name,
            sourceLaneId: lane.laneId,
            rankingShots: shots.map((entry, shotIndex) => ({
              shotId: entry.shotId,
              ringScore: 10,
              decimalScore: 10.4,
              decimalScoreSource: 'DEVICE',
              innerTen: entry.innerTen,
              seriesIndex: Math.floor(shotIndex / 10),
            })),
          }),
        );
    }
    snapshot.competitions[0]!.phase = 'MATCH_COMPLETE';
    snapshot.competitions[0]!.finishedAt = publishedAt;
    snapshot.competitions[0]!.publishedAt = publishedAt;
    const corrections = new ScoreCorrectionService(
      new SqliteScoreCorrectionRepository(db),
      {
        resolve: (id) => ({
          basis: final
            ? finalCorrectionBasis(finalRepository.findById(id)!, getMatchSeriesShotCounts(definition))
            : qualificationCorrectionBasis(
                resultRepository.findById(id)!,
                { revision: '', active: [] },
                qualificationSeriesLayout(resultRepository.findById(id)!, definition),
              ),
          scoring: definition.laneProtocol!.acc,
        }),
      },
      { load: () => ({ options: [], select: () => ({ revision: () => 'jury-v1' }) }) },
    );
    const events = eventsOf(registry.get(eventCode));
    const decisions = new SqliteScoringDecisionRepository(db);
    const reader = final
      ? new FinalResultsReader(
          events,
          finalRepository,
          decisions,
          new SqliteFinalPlacementReviewRepository(db),
          noResultClassificationOverlays,
          corrections,
        )
      : new QualificationResultsReader(
          events,
          resultRepository,
          decisions,
          registry,
          new SqliteParticipantRepository(db),
          noResultClassificationOverlays,
          noQualificationScoreOverlays,
          corrections,
        );
    const readProjection = vi.fn((rows: ResultDisplayProjection[]) => rows);
    const boards = new ResultBoardSnapshotService(
      snapshotOf<IResultBoardSource>({
        read: (_, scope) => {
          const projected =
            reader instanceof FinalResultsReader
              ? reader.projectSnapshot(eventId)
              : reader.getProjectionsByEvent(eventId);
          const results = Array.isArray(projected) ? projected.map((item) => item.result) : projected.snapshot.results;
          const display = Array.isArray(projected) ? projected.map((item) => item.display) : projected.display;
          const snapshotRevision = vistaDigest(results);
          return {
            projections: { display: results.length ? readProjection(display) : [] },
            verification: {
              eventId,
              resultScope: scope,
              snapshotRevision,
              currentApproval: null,
              readyForApproval: false,
              results: results.map((result) => ({
                resultId: result.id,
                rank: result.rank,
                entryStatus: 'entryStatus' in result ? result.entryStatus : null,
                playerName: result.playerName,
                affiliation: result.affiliation,
                totalScore: result.totalScore,
                classificationCode: result.classificationCode,
              })),
            },
            readiness: {
              supported: true,
              resultCount: results.length,
              rows: [],
              snapshotRevision,
              approvalId: null,
              approvalSnapshotRevision: null,
              verificationIssues: [],
            },
          };
        },
      }),
      {
        statusWith: (_, resultScope) => ({
          eventId,
          resultScope,
          currentSnapshotRevision: null,
          publicationCurrent: false,
          openProtestReferences: [],
          status: 'DRAFT',
          approvalId: null,
          postedAt: null,
          protestEndsAt: null,
        }),
      },
      {
        statusWith: () => ({
          eventId,
          currentSnapshotRevision: null,
          declarationCurrent: false,
          declaration: null,
        }),
      },
    );

    source = new DirectorVistaSource(
      new SqliteVistaSourceStore(db),
      vistaRecordSources(db),
      registry,
      journal,
      boards,
      identity,
      () => checkedAt,
    );
    source.observe(snapshot);
    const apply = (changes: ScoreCorrectionChange[]) => {
      const request = {
        resultId: ids[0]!,
        resultScope: final ? ('FINAL' as const) : ('QUALIFICATION' as const),
        caseId: randomUUID(),
        decisionId: randomUUID(),
        officialName: 'Jury',
        statement: 'Independent evidence checked',
        changes,
      };
      const preview = corrections.preview(request);
      return corrections.apply({ id: randomUUID(), request, expectedDigest: preview.digest, confirmed: true });
    };
    const withdraw = (applicationId: string) =>
      corrections.withdraw({
        id: randomUUID(),
        applicationId,
        officialName: 'Jury',
        statement: 'Correction withdrawn after review',
      });
    return { ids, observations, reader, corrections, apply, withdraw, readProjection };
  }

  function appendFinalDecision(rank: number, afterShot: number) {
    const repository = new SqliteFinalControlRepository(db);
    const decisionId = randomUUID();
    repository.appendDecision({
      id: decisionId,
      competitionId,
      eventId: null,
      competitionTypeId: 'AR60_FINAL',
      participantCount: 8,
      afterShot,
      rank,
      selectedLaneId: laneId,
      scoreSnapshot: [],
      tiedLaneIds: [],
      resolution: 'CLEAR_LOWEST',
      resolutionStatement: null,
      officialName: 'Official',
      ruleReference: 'Final',
      recordedAt: publishedAt,
    });
    repository.appendEntry({
      id: randomUUID(),
      decisionId,
      entryType: 'COMMAND_RESULT',
      commandId: randomUUID(),
      commandStatus: 'DONE',
      statement: 'Lane acknowledged',
      officialName: 'Official',
      recordedAt: publishedAt,
    });
    return decisionId;
  }

  function appendFinalShootOff() {
    const pack = ISSF_2026_RULE_PACKS.find((candidate) => candidate.eventCode === 'AR60_FINAL')!;
    const script = pack.capabilities.commands!.finalScript!;
    const checkpoint = script.main.find((step) => step.effect.type === 'CHECKPOINT')!;
    const repository = new SqliteFinalOperationRepository(db);
    const runId = randomUUID();
    repository.insertRun({
      id: runId,
      competitionId,
      eventId: null,
      competitionTypeId: 'AR60_FINAL',
      rulePackId: pack.id,
      scriptVersion: script.version,
      script,
      scheduledStartAt: startedAt,
      createdBy: 'Official',
      createdAt: publishedAt,
    });
    repository.appendEntry({
      id: randomUUID(),
      runId,
      entryType: 'SHOOT_OFF_STARTED',
      branch: 'SHOOT_OFF',
      iteration: 1,
      stepId: checkpoint.id,
      stepSnapshot: checkpoint,
      confirmationEntryId: null,
      executionStatus: null,
      commandId: null,
      eligibleLaneIds: [laneId, randomUUID()],
      statement: 'Tie',
      officialName: 'Official',
      recordedAt: publishedAt,
      metadata: null,
    });
    const shotId = randomUUID();
    repository.appendShootOffShot({
      id: randomUUID(),
      runId,
      iteration: 1,
      laneId,
      shotId,
      scoreX10: 104,
      sourceScoreX10: 104,
      x: 1,
      y: 2,
      firedAt: publishedAt,
      observedAt: publishedAt,
    });
    return shotId;
  }

  function transferBundle(snapshot: MqttControlSnapshotDto, destinationLaneId: string): ReserveLaneTransferBundle {
    const lane = snapshot.lanes[0]!;
    const content: Omit<ReserveLaneTransferBundle, 'digest'> = {
      version: 1,
      request: {
        id: randomUUID(),
        competitionId,
        sourceLaneId: lane.laneId,
        destinationLaneId,
        officialName: 'Official',
        statement: 'Target replacement',
      },
      sourceSafetyStopId: randomUUID(),
      capturedAt: publishedAt,
      summary: {
        athleteId: lane.assignment!.athlete!.id,
        athleteName: lane.assignment!.athlete!.name,
        matchShots: lane.score!.totalShotCount,
        totalScoreX10: lane.score!.totalScoreX10,
        remainingSeconds: 2600,
        rulePackFingerprint: snapshot.competitions[0]!.definitionBinding!.rulePack!.fingerprint.value,
      },
      competitionJson: JSON.stringify({ id: competitionId, sessionId: lane.competitionState!.sessionId }),
      sessionJson: JSON.stringify({ id: lane.competitionState!.sessionId }),
      assignmentJson: JSON.stringify({ competitionId, athlete: lane.assignment!.athlete }),
    };
    return { ...content, digest: vistaDigest(content) };
  }

  function addReserve(snapshot: MqttControlSnapshotDto): string {
    const reserve = structuredClone(control(registry, 'AR60').lanes[0]!);
    const destination = randomUUID();
    reserve.laneId = destination;
    reserve.competitionState!.laneId = destination;
    reserve.competitionState!.sessionId = randomUUID();
    reserve.assignment!.laneId = destination;
    reserve.assignment!.athlete = null;
    reserve.score!.laneId = destination;
    reserve.score!.sessionId = reserve.competitionState!.sessionId;
    snapshot.competitions[0]!.laneIds.push(destination);
    snapshot.lanes.push(reserve);
    return destination;
  }

  function movedLane(snapshot: MqttControlSnapshotDto, destination: string) {
    const moved = structuredClone(snapshot.lanes[0]!);
    moved.laneId = destination;
    moved.laneAlias = 'Reserve';
    moved.competitionState!.laneId = destination;
    moved.assignment!.laneId = destination;
    moved.score!.laneId = destination;
    return moved;
  }

  function recordTransfer(bundle: ReserveLaneTransferBundle, prepared: unknown = bundle, active: unknown = bundle) {
    const transfers = new SqliteReserveTransferRepository(db);
    transfers.create(bundle.request);
    for (const [operation, detail] of [
      ['SOURCE_PREPARED', prepared],
      ['TARGET_ACTIVE', active],
    ] as const)
      if (detail !== null) {
        // This fixture can intentionally store incomplete historical evidence.
        const entry = { id: randomUUID(), transferId: bundle.request.id, operation, recordedAt: publishedAt, detail };
        db.prepare(
          'INSERT INTO reserve_lane_transfer_events (id, transfer_id, operation, entry_json) VALUES (?, ?, ?, ?)',
        ).run(entry.id, entry.transferId, operation, JSON.stringify(entry));
      }
  }

  return {
    get db() {
      return db;
    },
    set db(value: typeof db) {
      db = value;
    },
    get registry() {
      return registry;
    },
    set registry(value: typeof registry) {
      registry = value;
    },
    get journal() {
      return journal;
    },
    set journal(value: typeof journal) {
      journal = value;
    },
    get source() {
      return source;
    },
    set source(value: typeof source) {
      source = value;
    },
    get checkedAt() {
      return checkedAt;
    },
    set checkedAt(value: typeof checkedAt) {
      checkedAt = value;
    },
    board,
    boardsForVista,
    seedQualificationEvent,
    officialSource,
    appendFinalDecision,
    appendFinalShootOff,
    transferBundle,
    addReserve,
    movedLane,
    recordTransfer,
  };
}
