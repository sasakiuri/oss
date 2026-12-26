import { createResultStorage } from '@/main/composition/createResultStorage';
import { ISSF_2026_RFPM } from '@sasakiuri/saika-rules';
import type Database from 'better-sqlite3';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';

import { EventId, Participant, ParticipantId } from '@/main/modules/championship';
import { QualificationResultsReader } from '@/main/modules/results/application/QualificationResultsReader';
import { FinalResult } from '@/main/modules/results/domain/FinalResult';
import { FinalResultId } from '@/main/modules/results/domain/FinalResultId';
import { Result } from '@/main/modules/results/domain/Result';
import { ResultId } from '@/main/modules/results/domain/ResultId';
import { SqliteFinalResultRepository } from '@/main/modules/results/infra/SqliteFinalResultRepository';
import { SqliteShotObservationEvidenceJournal } from '@/main/modules/mqtt/infra/SqliteShotObservationEvidenceJournal';
import type { IScoringDecisionRepository } from '@/main/modules/scoring-decisions';
import { ScoringDecision } from '@/main/modules/scoring-decisions/domain/ScoringDecision';
import { CompetitionTypeRegistry, competitionTypeFromRulePack, IssfStandardStrategy } from '@/shared/competitionTypes';

import { migratedDatabase, seedChampionship, seedEvent, seedParticipant } from '../../../../../helpers/database';
import { eventsOf } from '../../../../../helpers/eventDefinitions';
import {
  noQualificationScoreOverlays,
  noResultClassificationOverlays,
  noResultScoreCorrections,
} from '../../../../../helpers/resultCollaborators';

const CHAMPIONSHIP_ID = '99999999-9999-4999-8999-999999999999';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const FIRST_COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const SECOND_COMPETITION_ID = '88888888-8888-4888-8888-888888888888';
const FIRST_PARTICIPANT_ID = '44444444-4444-4444-8444-444444444444';
const SECOND_PARTICIPANT_ID = '66666666-6666-4666-8666-666666666666';
const REPLACEMENT_PARTICIPANT_ID = '77777777-7777-4777-8777-777777777777';

function createResult(participantId: string, score: number, competitionId: string): Result {
  return Result.create({
    id: ResultId.generate(),
    eventId: EventId.create(EVENT_ID),
    participantId: ParticipantId.create(participantId),
    playerName: `Athlete ${participantId}`,
    affiliation: 'Team',
    totalScore: score,
    seriesScores: [score],
    shots: [score],
    relayNumber: 2,
    status: 'published',
    sourceCompetitionId: competitionId,
    familyName: `Family ${participantId}`,
    sourceLaneId: `lane-${participantId}`,
    rankingShots: [
      {
        ringScore: Math.floor(score),
        decimalScore: score,
        innerTen: true,
        shotId: `shot-${participantId}`,
        seriesIndex: 0,
      },
    ],
  });
}

describe('SqliteResultRepository', () => {
  let database: Database.Database | undefined;

  afterEach(() => {
    database?.close();
    database = undefined;
  });

  beforeEach(() => {
    database = migratedDatabase();
    seedChampionship(database, { id: CHAMPIONSHIP_ID, name: 'Championship', date: '2026-09-01', venue: 'Range' });
    seedEvent(database, {
      id: EVENT_ID,
      championship_id: CHAMPIONSHIP_ID,
      name: 'Qualification',
      event_type: 'RFPM',
      round: 'Qualification',
      sort_order: 0,
    });
    for (const id of [FIRST_PARTICIPANT_ID, SECOND_PARTICIPANT_ID, REPLACEMENT_PARTICIPANT_ID]) {
      seedParticipant(database, { id, event_id: EVENT_ID, player_name: `Athlete ${id}`, sort_order: 0 });
    }
  });

  it('keeps a disputed entrant’s filed result while replacing the other return in the relay', () => {
    const store = createResultStorage(database!).resultRepository;
    const held = createResult(FIRST_PARTICIPANT_ID, 20, FIRST_COMPETITION_ID);
    const original = createResult(SECOND_PARTICIPANT_ID, 25, FIRST_COMPETITION_ID);
    store.replaceByCompetitionId(EVENT_ID, 2, FIRST_COMPETITION_ID, [held, original]);
    const revised = createResult(SECOND_PARTICIPANT_ID, 30, FIRST_COMPETITION_ID);
    store.replaceByCompetitionId(
      EVENT_ID,
      2,
      FIRST_COMPETITION_ID,
      [revised],
      new Map([[FIRST_PARTICIPANT_ID, { id: 'disputed', assignment: undefined, held: true }]]),
    );
    expect(store.findByParticipantId(FIRST_PARTICIPANT_ID)?.id.value).toBe(held.id.value);
    expect(store.findByParticipantId(SECOND_PARTICIPANT_ID)?.totalScore).toBe(30);
  });

  it('attributes adopted shots only to unambiguous sessions and preserves an uncertain Lane', () => {
    const db = database!;
    const store = createResultStorage(db).resultRepository;
    const scope = createResultStorage(db).resultCompetitionScope;
    const first = createResult(FIRST_PARTICIPANT_ID, 10, FIRST_COMPETITION_ID);
    store.save(first);
    const lane = first.sourceLaneId!;
    const shot = first.rankingShots[0]!.shotId;
    const insert = db.prepare(`INSERT INTO mqtt_competition_shot_observations
 (id,competition_id,lane_id,session_id,shot_id,legacy_raw_score_x10,calculated_score_x10,effective_score_x10,inner_ten,mode,fired_at,received_at,stage_index,scored,series_index,shot_number_in_series,is_recorded,is_replay,published_at,observed_at,payload_json)
 VALUES(?,?,?,?,?,100,100,100,0,'MATCH','a','b',0,1,0,1,1,0,'c','d','{}')`);
    const observe = (id: string, session: string, laneId = lane, shotId = shot) =>
      insert.run(id, FIRST_COMPETITION_ID, laneId, session, shotId);
    observe('a', 's1');
    observe('b', 's1');
    observe('c', 's2', 'unfiled');
    observe('d', 's3', 'unfiled', 'other');
    observe('e', 's4', 'alone');
    const sessions = () => scope.qualificationSourceSessions(FIRST_COMPETITION_ID);
    expect(sessions()).toEqual(
      new Map([
        [lane, new Map([['s1', FIRST_PARTICIPANT_ID]])],
        ['unfiled', new Map()],
      ]),
    );
    observe('f', 's2');
    expect(sessions().get(lane)).toEqual(new Map());
    expect(() =>
      store.replaceByCompetitionId(
        EVENT_ID,
        2,
        FIRST_COMPETITION_ID,
        [first],
        new Map([[FIRST_PARTICIPANT_ID, { id: 's1', assignment: undefined }]]),
      ),
    ).toThrow('Unverified session');
    observe('g', 's1', lane, 'unique');
    db.prepare('UPDATE results SET ranking_shots_detail=? WHERE id=?').run(
      JSON.stringify([{ shotId: 'unique' }]),
      first.id.value,
    );
    db.prepare('INSERT INTO qualification_source_assignments VALUES(?,?,?,?,?,?,?,?)').run(
      FIRST_COMPETITION_ID,
      lane,
      's1',
      EVENT_ID,
      SECOND_PARTICIPANT_ID,
      'a',
      'b',
      null,
    );
    expect(sessions().get(lane)?.get('s1')).toBeNull();
    db.prepare('UPDATE results SET ranking_shots_detail=? WHERE id=?').run('invalid', first.id.value);
    expect(sessions().get(lane)?.get('s1')).toBe(SECOND_PARTICIPANT_ID);
  });

  it('excludes pending originals only with positive attribution to another event', () => {
    const db = database!;
    const other = crypto.randomUUID();
    seedEvent(db, {
      id: other,
      championship_id: CHAMPIONSHIP_ID,
      name: 'Other',
      event_type: 'RFPM',
      round: 'Qualification',
      sort_order: 1,
    });
    const scope = createResultStorage(db).resultCompetitionScope;
    const original = new SqliteShotObservationEvidenceJournal(db);
    for (const [laneId, sessionId] of [
      ['left', 's1'],
      ['left', null],
      ['right', null],
      ['unknown', null],
    ] as const) {
      original.preservePending({
        laneId,
        sessionId,
        competitionId: FIRST_COMPETITION_ID,
        reason: 'UNKNOWN_FORMAT',
        bytes: Buffer.from(laneId + sessionId),
      });
    }
    const entries = original.findPending(FIRST_COMPETITION_ID);
    const foreign = entries.find((e) => e.sessionId === 's1')!;
    const right = entries.find((e) => e.laneId === 'right')!;
    const assign = db.prepare('INSERT INTO qualification_source_assignments VALUES(?,?,?,?,?,?,?,?)');
    assign.run(FIRST_COMPETITION_ID, 'left', 's1', other, FIRST_PARTICIPANT_ID, 'a', 'b', null);
    assign.run(FIRST_COMPETITION_ID, 'left', 's2', EVENT_ID, SECOND_PARTICIPANT_ID, 'a', 'b', null);
    const outside = () => scope.pendingOutsideEvent(EVENT_ID, FIRST_COMPETITION_ID, entries);
    expect(outside()).toEqual(new Set([foreign.id]));
    const hold = db.prepare('INSERT INTO archived_result_holds VALUES(?,?,?,?)');
    hold.run(other, FIRST_COMPETITION_ID, FIRST_PARTICIPANT_ID, right.id);
    hold.run(EVENT_ID, FIRST_COMPETITION_ID, SECOND_PARTICIPANT_ID, foreign.id);
    expect(outside()).toEqual(new Set([right.id]));
  });
  it('replaces only results created by the selected competition', () => {
    const repository = createResultStorage(database!).resultRepository;

    repository.replaceByCompetitionId(EVENT_ID, 2, FIRST_COMPETITION_ID, [
      createResult(FIRST_PARTICIPANT_ID, 10, FIRST_COMPETITION_ID),
    ]);
    repository.replaceByCompetitionId(EVENT_ID, 2, SECOND_COMPETITION_ID, [
      createResult(SECOND_PARTICIPANT_ID, 20, SECOND_COMPETITION_ID),
    ]);
    repository.replaceByCompetitionId(EVENT_ID, 2, FIRST_COMPETITION_ID, [
      createResult(REPLACEMENT_PARTICIPANT_ID, 30, FIRST_COMPETITION_ID),
    ]);

    expect(
      repository.findByEventIdAndRelay(EVENT_ID, 2).map((result) => ({
        participantId: result.participantId.value,
        sourceCompetitionId: result.sourceCompetitionId,
        familyName: result.familyName,
        sourceLaneId: result.sourceLaneId,
        rankingShots: result.rankingShots,
      })),
    ).toEqual([
      {
        participantId: REPLACEMENT_PARTICIPANT_ID,
        sourceCompetitionId: FIRST_COMPETITION_ID,
        familyName: `Family ${REPLACEMENT_PARTICIPANT_ID}`,
        sourceLaneId: `lane-${REPLACEMENT_PARTICIPANT_ID}`,
        rankingShots: [
          {
            ringScore: 30,
            decimalScore: 30,
            innerTen: true,
            shotId: `shot-${REPLACEMENT_PARTICIPANT_ID}`,
            seriesIndex: 0,
          },
        ],
      },
      {
        participantId: SECOND_PARTICIPANT_ID,
        sourceCompetitionId: SECOND_COMPETITION_ID,
        familyName: `Family ${SECOND_PARTICIPANT_ID}`,
        sourceLaneId: `lane-${SECOND_PARTICIPANT_ID}`,
        rankingShots: [
          {
            ringScore: 20,
            decimalScore: 20,
            innerTen: true,
            shotId: `shot-${SECOND_PARTICIPANT_ID}`,
            seriesIndex: 0,
          },
        ],
      },
    ]);
  });

  it.each([
    { totalSeries: 12, totalShots: 60 },
    { totalSeries: 6, totalShots: 60 },
    { totalSeries: 4, totalShots: 40 },
  ])('retains exact series and shot counts after restart: $totalSeries / $totalShots', (format) => {
    const series = Array.from({ length: format.totalSeries }, (_, index) => 40 + index);
    const shots = Array.from({ length: format.totalShots }, (_, index) => index % 11);
    const original = Result.create({
      id: ResultId.generate(),
      eventId: EventId.create(EVENT_ID),
      participantId: ParticipantId.create(FIRST_PARTICIPANT_ID),
      playerName: 'Athlete',
      affiliation: 'Team',
      totalScore: series.reduce((sum, score) => sum + score, 0),
      seriesScores: series,
      shots,
      relayNumber: 2,
      status: 'confirmed',
      format,
      sourceCompetitionId: FIRST_COMPETITION_ID,
    });
    createResultStorage(database!).resultRepository.save(original);
    const restored = createResultStorage(database!).resultRepository.findById(original.id.value)!;
    expect(restored.seriesScores).toEqual(series);
    expect(restored.shots).toEqual(shots);
    expect(restored.totalScore).toBe(original.totalScore);
    expect(restored.status).toBe('confirmed');
  });

  it('reads legacy six-column evidence without inventing missing series', () => {
    const repository = createResultStorage(database!).resultRepository;
    const original = createResult(FIRST_PARTICIPANT_ID, 10, FIRST_COMPETITION_ID);
    repository.save(original);
    database!.prepare('UPDATE results SET series_scores_json = NULL WHERE id = ?').run(original.id.value);
    expect(repository.findById(original.id.value)!.seriesScores).toEqual(original.seriesScores);
    expect(repository.findById(original.id.value)!.shots).toEqual(original.shots);
  });

  it.each([
    ['short legacy shots padded to sixty', '[10.5,10.2,9.8]', [10.5, 10.2, 9.8, ...Array<number>(57).fill(0)]],
    ['legacy shots of invalid JSON as none', '[10.5,', []],
    ['legacy shots that are not an array as none', '{"shots":[10.5]}', []],
    ['legacy shots with a non-number as none', '[10.5,"x",9.8]', []],
  ])('reads %s', (_case, shotsDetail, shots) => {
    const repository = createResultStorage(database!).resultRepository;
    const original = createResult(FIRST_PARTICIPANT_ID, 10, FIRST_COMPETITION_ID);
    repository.save(original);
    database!
      .prepare('UPDATE results SET series_scores_json = NULL, shots_detail = ? WHERE id = ?')
      .run(shotsDetail, original.id.value);
    const restored = repository.findById(original.id.value)!;
    expect(restored.shots).toEqual(shots);
    expect(restored.shots).toEqual(shots);
  });

  it('rejects corrupt extended series rather than silently falling back to six columns', () => {
    const repository = createResultStorage(database!).resultRepository;
    const original = createResult(FIRST_PARTICIPANT_ID, 10, FIRST_COMPETITION_ID);
    repository.save(original);
    database!.prepare('UPDATE results SET series_scores_json = ? WHERE id = ?').run('[null]', original.id.value);
    expect(() => repository.findById(original.id.value)).toThrow('invalid stored series');
  });

  it.each(['[null]', '["10"]', '[1e999]'])('rejects corrupt stored Final shots %s before score projection', (json) => {
    const repository = new SqliteFinalResultRepository(database!);
    const result = FinalResult.reconstruct({
      id: FinalResultId.generate(),
      eventId: EventId.create(EVENT_ID),
      participantId: ParticipantId.create(FIRST_PARTICIPANT_ID),
      playerName: 'Athlete',
      affiliation: '',
      firingPointNumber: 1,
      stage1Shots: [10],
      stage1Total: 10,
      stage2Shots: [],
      stage2Total: 0,
      totalScore: 10,
      finalRank: 1,
      remarks: '',
      status: 'finished',
    });
    repository.save(result);
    database!.prepare('UPDATE final_results SET stage1_shots = ? WHERE id = ?').run(json, result.id.value);
    expect(() => repository.findById(result.id.value)).toThrow('stage1_shots');
  });

  it.each([
    { damaged: null, held: false },
    { damaged: { shotId: 'original', innerTen: 'unknown' }, held: false },
    { damaged: { original: 'retained' }, held: true },
  ])('keeps the position and original evidence of a damaged ranking shot (%j)', ({ damaged, held }) => {
    const db = database!;
    const definition = competitionTypeFromRulePack(ISSF_2026_RFPM);
    const registry = new CompetitionTypeRegistry();
    registry.registerStrategy(new IssfStandardStrategy());
    registry.register(definition);
    const repository = createResultStorage(db).resultRepository;
    const shots = Array<number>(60).fill(10);
    shots[4] = 8;
    shots[5] = 9;
    if (held) shots[59] = 10.5;
    const original = Result.create({
      id: ResultId.generate(),
      eventId: EventId.create(EVENT_ID),
      participantId: ParticipantId.create(FIRST_PARTICIPANT_ID),
      playerName: 'Athlete',
      affiliation: 'Team',
      totalScore: 597,
      seriesScores: [48, 49, ...Array<number>(10).fill(50)],
      shots,
      relayNumber: 2,
      status: 'confirmed',
      format: definition.resultFormat,
      sourceCompetitionId: FIRST_COMPETITION_ID,
    });
    repository.save(original);
    const evidence = shots.map((score, index) => ({
      shotId: 'shot-' + index,
      ringScore: score,
      decimalScore: score,
      innerTen: score === 10,
      seriesIndex: Math.floor(index / 5),
      ...(index === 6 ? { scoreConflict: true } : {}),
    }));
    const stored = JSON.stringify([...evidence.slice(0, 5), damaged, ...evidence.slice(6)], null, 2);
    db.prepare('UPDATE results SET ranking_shots_detail=? WHERE id=?').run(stored, original.id.value);
    const reader = new QualificationResultsReader(
      eventsOf(definition),
      repository,
      { findByEventId: () => [] },
      registry,
      {
        findByEventId: () => [
          Participant.create(original.participantId, original.eventId, original.playerName, original.affiliation),
        ],
      },
      noResultClassificationOverlays,
      noQualificationScoreOverlays,
      noResultScoreCorrections,
    );
    const { result, display } = reader.getProjectionsByEvent(EVENT_ID)[0]!;
    expect(display.shots.slice(4, 7).map((shot) => [shot.score, shot.sourceShotId])).toEqual([
      [8, 'shot-4'],
      [9, null],
      [10, 'shot-6'],
    ]);
    expect(display.rankingShots.slice(4, 7)).toEqual([
      evidence[4],
      { shotId: null, ringScore: 9, decimalScore: null, innerTen: null, seriesIndex: 1 },
      evidence[6],
    ]);
    expect(result.projectionIssues).toContainEqual(expect.stringContaining('conflicting EST'));
    const loaded = repository.findById(original.id.value)!;
    repository.replaceByCompetitionId(EVENT_ID, 2, FIRST_COMPETITION_ID, [loaded]);
    expect(db.prepare('SELECT ranking_shots_detail FROM results WHERE id=?').pluck().get(original.id.value)).toBe(
      stored,
    );
    expect(reader.getByEvent(EVENT_ID)[0]!.revision).toBe(result.revision);
  });

  it('projects a last-series RFPM decision after DB reload and flags truncated legacy evidence', async () => {
    const definition = competitionTypeFromRulePack(ISSF_2026_RFPM);
    const registry = new CompetitionTypeRegistry();
    registry.registerStrategy(new IssfStandardStrategy());
    registry.register(definition);
    const repository = createResultStorage(database!).resultRepository;
    const original = Result.create({
      id: ResultId.generate(),
      eventId: EventId.create(EVENT_ID),
      participantId: ParticipantId.create(FIRST_PARTICIPANT_ID),
      playerName: 'Athlete',
      affiliation: 'Team',
      totalScore: 600,
      seriesScores: Array(12).fill(50),
      shots: Array(60).fill(10),
      relayNumber: 2,
      status: 'confirmed',
      format: definition.resultFormat,
      sourceCompetitionId: FIRST_COMPETITION_ID,
    });
    repository.save(original);
    const decision = ScoringDecision.create({
      eventId: EVENT_ID,
      participantId: FIRST_PARTICIPANT_ID,
      relayNumber: 2,
      resultScope: 'QUALIFICATION',
      resultIdAtDecision: original.id.value,
      sourceCompetitionId: FIRST_COMPETITION_ID,
      type: 'DEDUCTION',
      applicationPolicy: 'SPECIFIC_SHOT',
      seriesIndex: 11,
      shotIndex: 59,
      pointsX10: 20,
      ruleReference: 'Official incident',
      publicRemark: 'Two point deduction in the last series',
      officialName: 'RTS',
    });
    const reader = new QualificationResultsReader(
      eventsOf(definition),
      createResultStorage(database!).resultRepository,
      { findByEventId: () => [decision] } as unknown as IScoringDecisionRepository,
      registry,
      {
        findByEventId: () => [
          Participant.create(original.participantId, original.eventId, original.playerName, original.affiliation),
        ],
      },
      noResultClassificationOverlays,
      noQualificationScoreOverlays,
      noResultScoreCorrections,
    );
    const projected = (await reader.getByEvent(EVENT_ID))[0]!;
    expect(projected.totalScore).toBe(598);
    expect(projected.seriesScores).toEqual([...Array(11).fill(50), 48]);
    expect(projected.projectionIssues).toEqual([]);
    database!.prepare('UPDATE results SET series_scores_json = NULL').run();
    const legacy = (await reader.getByEvent(EVENT_ID))[0]!;
    expect(legacy.projectionIssues).toContainEqual(expect.stringContaining('requires 12'));
    expect(legacy.revision).not.toBe(projected.revision);
  });
});
