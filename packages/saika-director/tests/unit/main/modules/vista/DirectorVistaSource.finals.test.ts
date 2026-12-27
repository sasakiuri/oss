// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { ISSF_2026_RULE_PACKS } from '@sasakiuri/saika-rules';
import { describe, expect, it, vi } from 'vitest';
import { type IFinalControlRepository } from '@/main/modules/final-control';
import { SqliteFinalControlRepository } from '@/main/modules/final-control/infra/SqliteFinalControlRepository';
import { SqliteFinalOperationRepository } from '@/main/modules/final-operations/infra/SqliteFinalOperationRepository';
import { SqliteFinalResultRepository } from '@/main/modules/results/infra/SqliteFinalResultRepository';
import { PublishMqttFinalResultsHandler } from '@/main/modules/results/application/commands/PublishMqttFinalResultsHandler';
import { DirectorVistaSource } from '@/main/modules/vista/application/DirectorVistaSource';
import { SqliteVistaSourceStore } from '@/main/modules/vista/infra/SqliteVistaSourceStore';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import { seedParticipant } from '../../../../helpers/database';

import {
  useDirectorVistaFixture,
  competitionId,
  control,
  eventId,
  fire,
  identity,
  laneId,
  participantId,
  publishedAt,
  startedAt,
  vistaRecordSources,
} from '../../../../helpers/vista/directorVistaFixture';
import { eventsOf, filingFor } from '../../../../helpers/eventDefinitions';

// Director Vista source: Final provenance, placings and shoot-offs.
describe('Director Vista source', () => {
  const vista = useDirectorVistaFixture();

  it('persists MQTT Final provenance and excludes another Final from the selected source', async () => {
    vista.seedQualificationEvent('BR60S_FINAL');
    const snapshot = control(vista.registry, 'BR60S_FINAL');
    fire(snapshot);
    const second = structuredClone(snapshot.lanes[0]!);
    second.laneId = randomUUID();
    second.assignment!.laneId = second.laneId;
    second.assignment!.athlete!.id = randomUUID();
    second.score!.laneId = second.laneId;
    seedParticipant(vista.db, { id: second.assignment!.athlete!.id, event_id: eventId, player_name: 'Second' });
    const lanes = [snapshot.lanes[0]!, second];
    for (const lane of lanes) {
      lane.score!.totalShotCount = 24;
      lane.score!.totalScoreX10 = 2400;
      lane.score!.stages = [
        {
          stageIndex: 1,
          stageName: 'Match',
          stageTotalX10: 2400,
          series: [{ seriesIndex: 0, shots: Array<number>(24).fill(100), seriesTotalX10: 2400, isComplete: true }],
        },
      ];
    }
    const queryBus = {
      execute: vi.fn(async () =>
        lanes.map((lane, index) => ({
          participantId: lane.assignment!.athlete!.id,
          playerName: 'Athlete',
          affiliation: '',
          firingPointNumber: index + 1,
        })),
      ),
    } as unknown as QueryBus;
    const controlRepository = {
      findByCompetition: () => [
        {
          id: randomUUID(),
          competitionId,
          competitionTypeId: 'BR60S_FINAL',
          participantCount: lanes.length,
          eventId,
          rank: 2,
          selectedLaneId: second.laneId,
          afterShot: 24,
          commandCompleted: true,
          voided: false,
        },
      ],
    } as unknown as IFinalControlRepository;
    const repository = new SqliteFinalResultRepository(vista.db);
    const handler = filingFor(
      eventsOf(vista.registry.get('BR60S_FINAL')),
      'final',
      new PublishMqttFinalResultsHandler(queryBus, repository, controlRepository),
    );
    const command = {
      competitionId,
      competitionTypeId: 'BR60S_FINAL',
      eventId,
      relayNumber: 1,
      lanes: lanes.map((lane) => ({ laneId: lane.laneId, assignment: lane.assignment, score: lane.score, shots: [] })),
    };
    const result = await handler.execute(command);
    expect(result).toEqual({ savedCount: 2, errors: [] });
    const saved = vista.db
      .prepare('SELECT id, source_competition_id FROM final_results WHERE participant_id = ?')
      .get(participantId) as { id: string; source_competition_id: string };
    expect(saved.source_competition_id).toBe(competitionId);
    // An older Lane may omit sourceAssignment. A replacement athlete explicitly reported as
    // unverified by a current Lane must not displace the previously filed results.
    const unverified = structuredClone(command);
    const score = unverified.lanes[1]!.score!;
    score.sourceAssignment = null;
    await expect(handler.execute(unverified)).resolves.toEqual({
      savedCount: 0,
      errors: [`Unverified source assignment for archived session ${score.sessionId}`],
    });
    expect(repository.findById(saved.id)).not.toBeNull();
    repository.save(repository.findById(saved.id)!);
    expect(vista.db.prepare('SELECT source_competition_id FROM final_results WHERE id = ?').get(saved.id)).toEqual({
      source_competition_id: competitionId,
    });
    snapshot.competitions[0]!.phase = 'MATCH_COMPLETE';
    snapshot.competitions[0]!.finishedAt = publishedAt;
    vista.board.mockReturnValue({
      eventId,
      resultScope: 'FINAL',
      snapshotRevision: 'final',
      checkedAt: publishedAt,
      state: 'FINAL',
      postedAt: publishedAt,
      protestEndsAt: null,
      results: [
        {
          resultId: saved.id,
          rank: 1,
          playerName: 'Athlete',
          affiliation: '',
          totalScore: 239,
          entryStatus: 'COMPETING' as const,
          classificationCode: null,
        },
      ],
    });
    vista.source.observe(snapshot);
    const declared = await vista.source.snapshot(`${competitionId}:relay`);
    expect(declared.participants[0]!.total).toBe(239);
    expect(declared.ranking!.rows[0]!.rank).toBe(1);
    const reviewedBoard = await vista.board(eventId, 'FINAL');
    vista.board.mockReturnValue({
      ...reviewedBoard,
      snapshotRevision: 'reviewed-placement',
      results: reviewedBoard.results.map((row) => ({ ...row, rank: 2 })),
    });
    const reviewed = await vista.source.snapshot(`${competitionId}:relay`);
    expect(reviewed.ranking!.rows[0]!.rank).toBe(2);
    expect(reviewed.ranking!.revision).not.toBe(declared.ranking!.revision);
    vista.db.prepare('UPDATE final_results SET source_competition_id = ?').run(randomUUID());
    const archived = await vista.source.snapshot(`${competitionId}:relay`);
    expect(archived.ranking!.state).toBe('UNVERIFIED');
    expect(archived.participants[0]!.total).toBe(239);
  });

  it('uses the active shoot-off round as the zero-based current series', async () => {
    const snapshot = control(vista.registry, 'AR60_FINAL');
    fire(snapshot);
    snapshot.lanes[0]!.competitionState!.phase = 'SERIES_COMPLETE';
    snapshot.lanes[0]!.competitionState!.currentSeries.index = 6;
    const pack = ISSF_2026_RULE_PACKS.find((candidate) => candidate.eventCode === 'AR60_FINAL')!;
    const script = pack.capabilities.commands!.finalScript!;
    const checkpoint = script.main.find((step) => step.effect.type === 'CHECKPOINT')!;
    const repository = new SqliteFinalOperationRepository(vista.db);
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
      createdAt: startedAt,
    });
    repository.appendEntry({
      id: randomUUID(),
      runId,
      entryType: 'SHOOT_OFF_STARTED',
      branch: 'SHOOT_OFF',
      iteration: 2,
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
    const shotIds = [randomUUID(), randomUUID()];
    for (const [index, id] of shotIds.entries())
      repository.appendShootOffShot({
        id: randomUUID(),
        runId,
        iteration: index + 1,
        laneId,
        shotId: id,
        scoreX10: 104,
        sourceScoreX10: 104,
        x: 1,
        y: 2,
        firedAt: publishedAt,
        observedAt: publishedAt,
      });
    vista.source.observe(snapshot);
    const result = await vista.source.snapshot(`${competitionId}:relay`);
    const participant = result.participants[0]!;
    expect(participant).toMatchObject({ mode: 'shoot-off', currentSeries: 1 });
    expect(snapshot.competitions[0]!.activeTimer!.timerDurationSeconds).toBe(2700);
    expect(participant.clock).toBeNull();
    expect(result.clock).toBeNull();
    expect(participant.shots.map((shot) => shot.series)).toEqual([0, 1]);
    expect(
      participant.shots
        .filter((shot) => shot.mode === participant.mode && shot.series === participant.currentSeries)
        .map((shot) => shot.id),
    ).toEqual([`shoot-off:${shotIds[1]}`]);
  });

  it.each(['DONE', 'VOID'] as const)('keeps an unconfirmed Final elimination pending until %s', async (outcome) => {
    const snapshot = control(vista.registry, 'BR60S_FINAL');
    fire(snapshot);
    vista.source.observe(snapshot);
    const repository = new SqliteFinalControlRepository(vista.db);
    const decisionId = randomUUID();
    repository.appendDecision({
      id: decisionId,
      competitionId,
      eventId: null,
      competitionTypeId: 'BR60S_FINAL',
      participantCount: 2,
      afterShot: 24,
      rank: 2,
      selectedLaneId: laneId,
      scoreSnapshot: [],
      tiedLaneIds: [],
      resolution: 'CLEAR_LOWEST',
      resolutionStatement: null,
      officialName: 'Official',
      ruleReference: 'Final',
      recordedAt: publishedAt,
    });
    const pending = await vista.source.snapshot(`${competitionId}:relay`);
    expect(pending.participants[0]!.status).toBe('Elimination pending · rank 2 · after shot 24');
    expect(pending.ranking!.rows[0]!.rank).toBeNull();

    repository.appendEntry({
      id: randomUUID(),
      decisionId,
      ...(outcome === 'DONE'
        ? {
            entryType: 'COMMAND_RESULT' as const,
            commandId: randomUUID(),
            commandStatus: 'DONE' as const,
            statement: 'Lane acknowledged',
          }
        : { entryType: 'VOID' as const, commandId: null, commandStatus: null, statement: 'Decision withdrawn' }),
      officialName: 'Official',
      recordedAt: publishedAt,
    });
    const resolved = await vista.source.snapshot(`${competitionId}:relay`);
    expect(resolved.participants[0]!.status).toBe(outcome === 'DONE' ? 'Eliminated · rank 2 · after shot 24' : 'MATCH');
    expect(resolved.ranking!.rows[0]!.rank).toBe(outcome === 'DONE' ? 2 : null);
  });

  it.each([
    { captured: false, priorOperations: false },
    { captured: true, priorOperations: false },
    { captured: false, priorOperations: true },
    { captured: true, priorOperations: true },
  ])(
    'freezes Final operations at reset (snapshot=$captured, prior operations=$priorOperations)',
    async ({ captured, priorOperations }) => {
      const snapshot = control(vista.registry, 'AR60_FINAL');
      vista.source.observe(snapshot);
      const priorDecision = priorOperations ? vista.appendFinalDecision(8, 12) : null;
      const priorShot = priorOperations ? vista.appendFinalShootOff() : null;
      if (captured) await vista.source.snapshot(`${competitionId}:relay`);
      const commandId = randomUUID();
      snapshot.lanes[0]!.score!.publishedAt = publishedAt;
      snapshot.lastCommand = {
        commandId,
        competitionId,
        action: 'reset-session',
        success: true,
        lanes: [{ laneId, status: 'done', acknowledgedAt: publishedAt }],
      };
      vista.source.observe(snapshot);
      if (priorDecision)
        new SqliteFinalControlRepository(vista.db).appendEntry({
          id: randomUUID(),
          decisionId: priorDecision,
          entryType: 'VOID',
          commandId: null,
          commandStatus: null,
          statement: 'Later operation review',
          officialName: 'Official',
          recordedAt: publishedAt,
        });
      vista.appendFinalDecision(7, 14);
      const laterShot = vista.appendFinalShootOff();
      fire(snapshot);
      vista.source.observe(snapshot);
      for (const restarted of [false, true]) {
        if (restarted)
          vista.source = new DirectorVistaSource(
            new SqliteVistaSourceStore(vista.db),
            vistaRecordSources(vista.db),
            vista.registry,
            vista.journal,
            vista.boardsForVista,
            identity,
            () => vista.checkedAt,
          );
        const archived = await vista.source.snapshot(`${competitionId}:relay`);
        expect(archived.participants[0]!.status).toBe(
          priorOperations ? 'Eliminated · rank 8 · after shot 12' : 'READY',
        );
        expect(archived.participants[0]!.shots.map((shot) => shot.id)).toEqual(
          priorShot ? [`shoot-off:${priorShot}`] : [],
        );
        expect(archived.participants[0]!.mode).toBe(priorOperations ? 'shoot-off' : 'sighting');
        const current = await vista.source.snapshot(`${competitionId}:reset:${commandId}:relay`);
        expect(current.participants[0]!.status).toBe('Eliminated · rank 7 · after shot 14');
        expect(current.participants[0]!.shots.map((shot) => shot.id)).toEqual([`shoot-off:${laterShot}`]);
        expect(current.participants[0]!.mode).toBe('shoot-off');
      }
    },
  );
});
