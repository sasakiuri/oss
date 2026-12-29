// SPDX-License-Identifier: Apache-2.0
import { vistaResultLayout } from '@/main/modules/vista/application/VistaResultLayout';
import type { VistaParticipant, VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';
import { describe, expect, it, vi } from 'vitest';
import { vistaDigest } from '@/main/modules/vista/application/directorVistaDefinition';
import { VistaSnapshotProjector } from '@/main/modules/vista/application/VistaSnapshotProjector';
import {
  missingResetOperations,
  type CanonicalSnapshot,
  type DirectorVistaResultProjection,
  type Lane,
  type SavedSource,
} from '@/main/modules/vista/application/VistaSourceModel';
import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';

import {
  InMemoryVistaReaders,
  at,
  athleteId,
  competitionId,
  completedTransfer,
  finalDecision,
  finish,
  laneId,
  laneShots,
  noOperations,
  publishedAt,
  savedSource,
  sessionId,
  shootOff,
  shootOffShot,
  shotId,
  shotObservation,
  vistaDefinition,
  vistaLane,
  vistaRegistry,
} from '../../../../helpers/vista/vistaProjectionReaders';

// VistaSnapshotProjector with in-memory readers and hand-built saved sources.

const registry = vistaRegistry();
const eventId = 'e0000000-0000-4000-8000-000000000001';
const resetCommandId = 'deadbeef-0000-4000-8000-000000000001';
const interruptionId = 'e1000000-0000-4000-8000-000000000001';
const safetyStopId = 'e2000000-0000-4000-8000-000000000001';

type Shot = VistaParticipant['shots'][number];
type Ranking = NonNullable<VistaSnapshot['ranking']>;
type BoardRow = ResultBoardSnapshotDto['results'][number];
type Interruption = NonNullable<NonNullable<Lane['competitionState']>['interruption']>;

function setup(eventCode = 'BR60S') {
  const definition = vistaDefinition(registry, eventCode);
  const readers = new InMemoryVistaReaders(registry);
  return { definition, readers, projector: new VistaSnapshotProjector(readers) };
}

function project(projector: VistaSnapshotProjector, source: SavedSource): VistaParticipant[] {
  return projector.projectParticipants(projector.readInputs(source)).participants;
}

const matchShot = (id: string, sequence: number, score: number, overrides: Partial<Shot> = {}): Shot => ({
  id,
  sequence,
  x: 1.5,
  y: -2,
  score,
  mode: 'match',
  stage: 1,
  series: 0,
  recorded: true,
  corrected: false,
  ...overrides,
});

/** The running stage clock of vistaCompetition, sampled when it was published. */
const stageClock = {
  generation: `${competitionId}:${publishedAt}:1:null`,
  revision: Date.parse(publishedAt),
  label: 'Stage',
  state: 'running',
  remainingMs: 2_700_000,
  sampledAt: Date.parse(publishedAt),
};

function interruption(status: Interruption['status'], overrides: Partial<Interruption> = {}): Interruption {
  return {
    interruptionId,
    status,
    pausedAt: at(10),
    capturedAt: at(10),
    capturedRemainingSeconds: 2500,
    capturedTotalSeconds: 2700,
    resumeAt: null,
    authorizedRemainingSeconds: null,
    unlimitedSightingShots: null,
    ...overrides,
  };
}

function safetyStop(lane: number, timerCompetitionId: string | null): NonNullable<Lane['safetyState']> {
  return {
    laneId: laneId(lane),
    status: 'STOPPED',
    safetyStopId,
    reason: 'Target fault',
    stoppedBy: 'Official',
    stoppedAt: at(25),
    timerSnapshot: timerCompetitionId
      ? { competitionId: timerCompetitionId, remainingSeconds: 2600, totalSeconds: 2700, frozenAt: at(25) }
      : null,
    clearedBy: null,
    clearanceReason: null,
    clearedAt: null,
    publishedAt: at(25),
  };
}

function hardware(lane: number, status: 'connected' | 'disconnected'): NonNullable<Lane['hardware']> {
  return { laneId: laneId(lane), laneAlias: `Lane ${lane}`, connection: { status }, appVersion: '1.0.0', publishedAt };
}

function boardRow(lane: number, rank: number, totalScore: number, overrides: Partial<BoardRow> = {}): BoardRow {
  return {
    resultId: `result-${lane}`,
    rank,
    entryStatus: 'COMPETING',
    playerName: `Athlete ${lane}`,
    affiliation: `Club ${lane}`,
    totalScore,
    classificationCode: null,
    ...overrides,
  };
}

function board(
  resultScope: ResultBoardSnapshotDto['resultScope'],
  results: BoardRow[],
  overrides: Partial<ResultBoardSnapshotDto> = {},
): ResultBoardSnapshotDto {
  return {
    eventId,
    resultScope,
    snapshotRevision: 'board-revision',
    checkedAt: publishedAt,
    state: 'OFFICIAL',
    postedAt: publishedAt,
    protestEndsAt: null,
    results,
    ...overrides,
  };
}

function resultProjection(
  lane: number,
  shots: DirectorVistaResultProjection['shots'],
  seriesScores: number[],
  overrides: Partial<DirectorVistaResultProjection> = {},
): DirectorVistaResultProjection {
  return {
    resultId: `result-${lane}`,
    participantId: athleteId(lane),
    familyName: `Athlete ${lane}`,
    seriesScores,
    status: 'finished',
    rankingShots: [],
    shots,
    ...overrides,
  };
}

/** A result shot that names its source shot and original position. */
const sourceShot = (lane: number, shot: number, score: number, corrected = false) => ({
  score,
  sourceShotId: shotId(lane, shot),
  sourceShotIndex: shot - 1,
  corrected,
});

describe('VistaSnapshotProjector', () => {
  describe('label', () => {
    it('names the event or competition type, the round, the relay, the competition and the reset', () => {
      const { definition, projector } = setup();
      const source = savedSource(registry, 'BR60S', [vistaLane(definition, 1)]);
      expect(projector.label(source)).toBe('10m Beam Rifle 60 Shots Standing · Qualification · c0ffee00');
      expect(projector.label({ ...source, eventName: 'Event', relay: '2', resetCommandId })).toBe(
        'Event · Qualification · Relay 2 · c0ffee00 · Reset deadbeef',
      );
    });
  });

  describe('vistaResultLayout', () => {
    it('locates a scored series by its result shot and series offsets', () => {
      const qualification = setup();
      const source = savedSource(registry, 'BR60S', [vistaLane(qualification.definition, 1)]);
      const layout = vistaResultLayout(source);
      expect(layout.slot(1, 0)).toEqual({ shotOffset: 0, seriesOffset: 0, shots: 10 });
      expect(layout.slot(1, 5)).toEqual({ shotOffset: 50, seriesOffset: 5, shots: 10 });
      expect(layout.slot(0, 0)).toBeNull();
      expect(layout.slot(1, 6)).toBeNull();

      const final = setup('BR60S_FINAL');
      const finalSource = savedSource(registry, 'BR60S_FINAL', [vistaLane(final.definition, 1)]);
      const finals = vistaResultLayout(finalSource);
      expect(finals.positions[9]).toEqual({ stage: 1, series: 1 });
      expect(finals.positions[10]).toEqual({ stage: 2, series: 0 });
      expect(finals.slot(1, 1)).toEqual({ shotOffset: 5, seriesOffset: 1, shots: 5 });
      expect(finals.slot(2, 0)).toEqual({ shotOffset: 10, seriesOffset: 2, shots: 1 });
      expect(finals.slot(2, 13)).toEqual({ shotOffset: 23, seriesOffset: 15, shots: 1 });
    });
  });

  describe('projectParticipants', () => {
    it('projects a live Lane from its journal shots in firing order, with its score and the range clock', () => {
      const { definition, readers, projector } = setup();
      const lane = vistaLane(definition, 1, [104, 98, 101]);
      const source = savedSource(registry, 'BR60S', [lane], {
        observedSeriesCounts: { [`${sessionId(1)}:0:0`]: 1, [`${sessionId(1)}:1:0`]: 3 },
      });
      readers.register(1, { playerName: 'Registered Athlete', affiliation: 'Range Club' });
      const [first, second, third] = laneShots(definition, 1, [104, 98, 101]);
      // A sighting shot on another target profile has no coordinates on this target.
      const sighting = shotObservation(definition, 1, 1, {
        shotId: 'lane-1-sighting-1',
        mode: 'SIGHTING',
        stageIndex: 0,
        scored: false,
        isRecorded: false,
        effectiveScoreX10: 95,
        targetProfileId: 'ISSF_AIR_RIFLE_10M_2026',
      });
      readers.journal.push(third!, sighting, first!, second!);
      readers.time = Date.parse(at(61));

      expect(projector.projectParticipants(projector.readInputs(source))).toEqual({
        shootOffActive: false,
        participants: [
          {
            id: athleteId(1),
            laneId: laneId(1),
            laneName: 'Lane 1',
            name: 'Registered Athlete',
            affiliation: 'Range Club',
            assignmentRevision: vistaDigest({
              laneId: laneId(1),
              sessionId: sessionId(1),
              assignment: lane.assignment,
              transfers: [],
            }),
            dataState: 'live',
            status: 'MATCH',
            total: 30.3,
            shotCount: 3,
            currentStage: 1,
            currentSeries: 0,
            mode: 'match',
            series: [{ stage: 1, index: 0, total: 30.3 }],
            shots: [
              matchShot('lane-1-sighting-1', 1, 9.5, { x: null, y: null, mode: 'sighting', stage: 0, recorded: false }),
              matchShot(shotId(1, 1), 2, 10.4),
              matchShot(shotId(1, 2), 3, 9.8),
              matchShot(shotId(1, 3), 4, 10.1),
            ],
            historyComplete: true,
            clock: stageClock,
          },
        ],
      });
    });

    it('scopes the journal to the Lane session history and shows the latest publication of each shot', () => {
      const { definition, readers, projector } = setup();
      const preparation = 'b0000000-0000-4000-8000-0000000000ff';
      const source = savedSource(registry, 'BR60S', [vistaLane(definition, 1, [104])], {
        sessionHistory: { [sessionId(1)]: [preparation, sessionId(1)] },
      });
      readers.journal.push(
        shotObservation(definition, 1, 1, {
          shotId: 'lane-1-sighting-1',
          sessionId: preparation,
          mode: 'SIGHTING',
          stageIndex: 0,
          scored: false,
          isRecorded: false,
        }),
        // The replay is journaled before the original, but its publication is the later one.
        shotObservation(definition, 1, 1, { effectiveScoreX10: 104, isReplay: true, publishedAt: new Date(at(5)) }),
        shotObservation(definition, 1, 1, { effectiveScoreX10: 98 }),
        shotObservation(definition, 1, 2, { sessionId: 'b0000000-0000-4000-8000-0000000000ee' }),
        // Lane 2 is not a Lane of this source.
        shotObservation(definition, 2, 1),
      );

      const [participant] = project(projector, source);
      expect(participant!.shots).toEqual([
        matchShot('lane-1-sighting-1', 1, 10, { mode: 'sighting', stage: 0, recorded: false }),
        matchShot(shotId(1, 1), 2, 10.4),
      ]);
      expect(participant!.historyComplete).toBe(true);
    });

    it('counts visible history across linked sessions but verifies scores only in the active one', () => {
      const { definition, readers, projector } = setup();
      const lane = vistaLane(definition, 1, [104]);
      lane.competitionState!.currentSeries.shotsRecorded = 2;
      const current = sessionId(1);
      const earlier = sessionId(2);
      const source = savedSource(registry, 'BR60S', [lane], {
        sessionHistory: { [current]: [earlier, current] },
        observedSeriesCounts: { [`${earlier}:1:0`]: 1, [`${current}:1:0`]: 1, [`${current}:1:1`]: 0 },
      });
      readers.journal.push(
        shotObservation(definition, 1, 1, { shotId: 'earlier', sessionId: earlier, effectiveScoreX10: 98 }),
        ...laneShots(definition, 1, [104]),
      );

      expect(project(projector, source)[0]).toMatchObject({ shotCount: 1, historyComplete: true });
      // Moving a count between sessions leaves the visible total unchanged.
      source.observedSeriesCounts[`${earlier}:1:0`] = 0;
      source.observedSeriesCounts[`${current}:1:0`] = 2;
      expect(project(projector, source)[0]!.historyComplete).toBe(false);
    });

    interface HistoryScenario {
      definition: ReturnType<typeof vistaDefinition>;
      source: SavedSource;
      lane: Lane;
      journal: InMemoryVistaReaders['journal'];
    }
    it.each<[string, (scenario: HistoryScenario) => void]>([
      [
        'a recorded shot is missing from the journal',
        ({ journal }) => {
          journal.pop();
        },
      ],
      [
        'a journal score differs from the Lane score',
        ({ journal }) => {
          journal[1] = { ...journal[1]!, effectiveScoreX10: 97 };
        },
      ],
      [
        'two journal shots claim one score position',
        ({ definition, journal }) => {
          journal.push(shotObservation(definition, 1, 2, { shotId: 'lane-1-duplicate-2', effectiveScoreX10: 98 }));
        },
      ],
      [
        'two shots occupy the same position even though the shot count matches',
        ({ journal }) => {
          journal[1] = { ...journal[1]!, shotNumberInSeries: 1 };
        },
      ],
      [
        'the session was not observed from its start',
        ({ source }) => {
          source.observedFromStart = [];
        },
      ],
      [
        'a series was once seen with more shots than the journal holds',
        ({ source }) => {
          source.observedSeriesCounts[`${sessionId(1)}:1:0`] = 3;
        },
      ],
      [
        'the Lane reports another count for its current series',
        ({ lane }) => {
          lane.competitionState!.currentSeries.shotsRecorded = 3;
        },
      ],
    ])('marks the history incomplete when %s', (_, change) => {
      const { definition, readers, projector } = setup();
      const lane = vistaLane(definition, 1, [104, 98]);
      const source = savedSource(registry, 'BR60S', [lane], {
        observedSeriesCounts: { [`${sessionId(1)}:1:0`]: 2 },
      });
      readers.journal.push(...laneShots(definition, 1, [104, 98]));
      expect(project(projector, source)[0]!.historyComplete).toBe(true);

      change({ definition, source, lane, journal: readers.journal });
      expect(project(projector, source)[0]!.historyComplete).toBe(false);
    });

    it.each<[string, (lane: Lane) => void]>([
      [
        'session',
        (lane) => {
          lane.score!.sessionId = sessionId(9);
        },
      ],
      [
        'scoring mode',
        (lane) => {
          lane.score!.acc = 'RING';
        },
      ],
    ])('shows no total or series from a Lane score of another %s', (_, change) => {
      const { definition, readers, projector } = setup();
      const lane = vistaLane(definition, 1, [104]);
      change(lane);
      readers.journal.push(...laneShots(definition, 1, [104]));

      expect(project(projector, savedSource(registry, 'BR60S', [lane]))[0]).toMatchObject({
        total: null,
        shotCount: null,
        series: [],
        historyComplete: false,
        shots: [matchShot(shotId(1, 1), 1, 10.4)],
      });
    });

    it('shows an unscored stage and a sighting interruption in sighting mode', () => {
      const { definition, projector } = setup();
      const preparation = vistaLane(definition, 1);
      preparation.competitionState = {
        ...preparation.competitionState!,
        phase: 'SIGHTING',
        currentStage: { index: 0, name: 'Preparation', scored: false, totalSeries: 1 },
        currentSeries: { index: 0, shotsRecorded: 2, maxShots: 0 },
      };
      const resumed = vistaLane(definition, 2, [104]);
      resumed.competitionState!.interruption = interruption('SIGHTING', {
        resumeAt: at(10),
        authorizedRemainingSeconds: 600,
        unlimitedSightingShots: true,
      });

      const participants = project(projector, savedSource(registry, 'BR60S', [preparation, resumed]));
      expect(
        participants.map(({ status, total, shotCount, currentStage, mode }) => ({
          status,
          total,
          shotCount,
          currentStage,
          mode,
        })),
      ).toEqual([
        { status: 'SIGHTING', total: null, shotCount: 2, currentStage: 0, mode: 'sighting' },
        { status: 'MATCH', total: 10.4, shotCount: 1, currentStage: 1, mode: 'sighting' },
      ]);
    });

    it.each<[VistaParticipant['dataState'], string, (source: SavedSource) => void]>([
      ['live', 'a confirmed Lane of a connected upstream', () => {}],
      [
        'live',
        'a Lane with connected hardware',
        (source) => {
          source.lanes[0]!.hardware = hardware(1, 'connected');
        },
      ],
      [
        'stale',
        'a disconnected upstream',
        (source) => {
          source.upstreamConnected = false;
        },
      ],
      [
        'stale',
        'an unconfirmed Lane',
        (source) => {
          source.confirmedLaneIds = [];
        },
      ],
      [
        'stale',
        'disconnected Lane hardware',
        (source) => {
          source.lanes[0]!.hardware = hardware(1, 'disconnected');
        },
      ],
      [
        'saved',
        'a finished Lane whose score carries its finish snapshot, even offline',
        (source) => {
          finish(source, at(1801));
          source.upstreamConnected = false;
        },
      ],
      [
        'stale',
        'a finished competition without the Lane finish snapshot',
        (source) => {
          finish(source, at(1801));
          delete source.lanes[0]!.score!.finalSnapshotCommandId;
        },
      ],
      [
        'stale',
        'a Lane still in the match even when the finish command IDs agree',
        (source) => {
          finish(source, at(1801));
          source.lanes[0]!.competitionState!.phase = 'MATCH';
        },
      ],
      [
        'stale',
        'a finished Lane with neither finish command ID',
        (source) => {
          finish(source, at(1801));
          delete source.lanes[0]!.competitionState!.finalSnapshotCommandId;
          delete source.lanes[0]!.score!.finalSnapshotCommandId;
        },
      ],
    ])('shows %s data for %s', (dataState, _, change) => {
      const { definition, projector } = setup();
      const source = savedSource(registry, 'BR60S', [vistaLane(definition, 1, [104])]);
      change(source);

      const [participant] = project(projector, source);
      expect(participant!.dataState).toBe(dataState);
      // Stale data shows no clock.
      expect(participant!.clock === null).toBe(dataState === 'stale');
    });

    it('names participants from their registration, their Lane assignment or the Lane itself', () => {
      const { definition, readers, projector } = setup();
      const lanes = [1, 2, 3, 4].map((lane) => vistaLane(definition, lane));
      readers.register(1, { playerName: 'Registered Athlete', affiliation: 'Range Club', entryStatus: 'DNS' });
      lanes[1]!.assignment!.athlete!.teamName = 'Team Two';
      lanes[2]!.laneAlias = '';
      lanes[2]!.assignment!.athlete = null;
      lanes[3]!.laneAlias = '';
      lanes[3]!.firingPointNumber = null;
      lanes[3]!.assignment = null;

      expect(
        project(projector, savedSource(registry, 'BR60S', lanes)).map(
          ({ id, laneName, name, affiliation, status }) => ({
            id,
            laneName,
            name,
            affiliation,
            status,
          }),
        ),
      ).toEqual([
        { id: athleteId(1), laneName: 'Lane 1', name: 'Registered Athlete', affiliation: 'Range Club', status: 'DNS' },
        { id: athleteId(2), laneName: 'Lane 2', name: 'Athlete 2', affiliation: 'Team Two', status: 'MATCH' },
        { id: `${laneId(3)}:${sessionId(3)}`, laneName: 'Lane 3', name: null, affiliation: null, status: 'MATCH' },
        { id: `${laneId(4)}:${sessionId(4)}`, laneName: laneId(4), name: null, affiliation: null, status: 'MATCH' },
      ]);
    });

    it('continues the journal of a participant across acknowledged reserve transfers, including chained moves', () => {
      const { definition, readers, projector } = setup();
      // Lanes 1 and 2 retired in turn; Lane 3 activated the session of athlete 1 with its three shots.
      const moved = (lane: number, scoresX10: number[], retired: boolean) => {
        const result = vistaLane(definition, lane, scoresX10);
        result.competitionState!.sessionId = sessionId(1);
        result.score!.sessionId = sessionId(1);
        if (retired) result.competitionState!.phase = 'FINISHED';
        result.assignment!.athlete = retired ? null : { id: athleteId(1), name: 'Athlete 1', startNumber: 1 };
        return result;
      };
      const destination = moved(3, [104, 98, 101], false);
      const other = vistaLane(definition, 4, [100]);
      const source = savedSource(registry, 'BR60S', [
        moved(1, [104], true),
        moved(2, [104, 98], true),
        destination,
        other,
      ]);
      source.competition.transferredSourceLaneIds = [laneId(1), laneId(2)];
      readers.journal.push(
        shotObservation(definition, 1, 1, { sessionId: sessionId(1), effectiveScoreX10: 104 }),
        shotObservation(definition, 2, 2, { sessionId: sessionId(1), effectiveScoreX10: 98 }),
        shotObservation(definition, 3, 3, { sessionId: sessionId(1), effectiveScoreX10: 101 }),
        ...laneShots(definition, 4, [100]),
      );
      readers.currentOperations = {
        ...noOperations(),
        completedTransfers: [completedTransfer(1, 2, 1), completedTransfer(2, 3, 1)],
      };

      const participants = project(projector, source);
      expect(participants).toHaveLength(2);
      expect(participants[0]).toMatchObject({
        id: athleteId(1),
        laneId: laneId(3),
        total: 30.3,
        shotCount: 3,
        historyComplete: true,
        assignmentRevision: vistaDigest({
          laneId: laneId(3),
          sessionId: sessionId(1),
          assignment: destination.assignment,
          transfers: ['transfer-1-2', 'transfer-2-3'],
        }),
      });
      expect(participants[0]!.shots.map((shot) => shot.id)).toEqual([shotId(1, 1), shotId(2, 2), shotId(3, 3)]);
      expect(participants[1]).toMatchObject({
        id: athleteId(4),
        shots: [{ id: shotId(4, 1) }],
        assignmentRevision: vistaDigest({
          laneId: laneId(4),
          sessionId: sessionId(4),
          assignment: other.assignment,
          transfers: [],
        }),
      });

      // Without the acknowledged transfers each Lane shows only its own journal.
      readers.currentOperations = noOperations();
      expect(
        project(projector, source).map((participant) => [
          participant.id,
          participant.shots.map((shot) => shot.id),
          participant.historyComplete,
        ]),
      ).toEqual([
        [`${laneId(1)}:${sessionId(1)}`, [shotId(1, 1)], true],
        [`${laneId(2)}:${sessionId(1)}`, [shotId(2, 2)], false],
        [athleteId(1), [shotId(3, 3)], false],
        [athleteId(4), [shotId(4, 1)], true],
      ]);
    });

    it('follows each predecessor once and keeps transfer and shoot-off order when a Lane is revisited', () => {
      const { definition, projector } = setup();
      const destination = vistaLane(definition, 3, [104, 98, 101]);
      const source = savedSource(registry, 'BR60S', [destination]);
      const completedTransfers = [
        completedTransfer(2, 1, 3),
        completedTransfer(1, 2, 3),
        completedTransfer(4, 5, 4),
        completedTransfer(2, 3, 3),
      ];
      const observations = [104, 98, 101, 99].map((score, index) =>
        shotObservation(definition, index + 1, index + 1, {
          sessionId: sessionId(3),
          effectiveScoreX10: score,
        }),
      );
      const result = projector.projectParticipants({
        source,
        observations,
        operations: {
          ...noOperations(),
          completedTransfers,
          shootOffShots: [shootOffShot(2, 1, 98), shootOffShot(4, 1, 100), shootOffShot(1, 2, 101)],
        },
      });
      expect(result.participants).toHaveLength(1);
      const participant = result.participants[0]!;
      expect(participant.historyComplete).toBe(true);
      expect(participant.shots.map(({ id }) => id)).toEqual([
        shotId(1, 1),
        shotId(2, 2),
        shotId(3, 3),
        'shoot-off:shoot-off-2-1',
        'shoot-off:shoot-off-1-2',
      ]);
      expect(participant.assignmentRevision).toBe(
        vistaDigest({
          laneId: laneId(3),
          sessionId: sessionId(3),
          assignment: destination.assignment,
          transfers: ['transfer-2-1', 'transfer-1-2', 'transfer-2-3'],
        }),
      );
    });

    it('keeps the last delivery in journal order at equal publication times across a transfer', () => {
      const { definition, readers, projector } = setup();
      const moved = vistaLane(definition, 2, [104]);
      moved.competitionState!.sessionId = sessionId(1);
      moved.score!.sessionId = sessionId(1);
      const source = savedSource(registry, 'BR60S', [moved, vistaLane(definition, 3, [100])], {
        observedSeriesCounts: { [`${sessionId(1)}:1:0`]: 1, [`${sessionId(3)}:1:0`]: 2 },
      });
      readers.currentOperations.completedTransfers = [completedTransfer(1, 2, 1)];
      readers.journal.push(
        shotObservation(definition, 1, 1, { effectiveScoreX10: 98 }),
        shotObservation(definition, 3, 1),
        shotObservation(definition, 2, 1, { sessionId: sessionId(1), shotId: shotId(1, 1), effectiveScoreX10: 104 }),
      );

      expect(project(projector, source)).toMatchObject([
        { historyComplete: true, shots: [{ id: shotId(1, 1), score: 10.4 }] },
        { historyComplete: false, shots: [{ id: shotId(3, 1), score: 10 }] },
      ]);
    });

    it('reads only the shots of the run after a reset through the Lane shot window', () => {
      const { definition, readers, projector } = setup();
      const source = savedSource(registry, 'BR60S', [vistaLane(definition, 1, [104])], {
        resetCommandId,
        shotWindows: { [laneId(1)]: { after: at(10), before: null } },
      });
      const previousRun = { shotId: 'lane-1-previous-run', firedAt: new Date(at(5)), publishedAt: new Date(at(5)) };
      readers.journal.push(
        shotObservation(definition, 1, 1, previousRun),
        // Republished after the reset; its first publication still belongs to the previous run.
        shotObservation(definition, 1, 1, { ...previousRun, publishedAt: new Date(at(13)), isReplay: true }),
        // First published after the reset, but fired before it.
        shotObservation(definition, 1, 2, {
          shotId: 'lane-1-late-replay',
          firedAt: new Date(at(6)),
          publishedAt: new Date(at(12)),
          isReplay: true,
        }),
        shotObservation(definition, 1, 1, {
          firedAt: new Date(at(12)),
          publishedAt: new Date(at(12)),
          effectiveScoreX10: 104,
        }),
      );

      const [participant] = project(projector, source);
      expect(participant!.shots.map((shot) => shot.id)).toEqual([shotId(1, 1)]);
      expect(participant!.historyComplete).toBe(true);
    });

    it('checks the first publication across late deliveries and refreshes the Lane boundaries on each read', () => {
      const { definition, readers } = setup();
      const source = savedSource(registry, 'BR60S', [vistaLane(definition, 1, [104, 98])]);
      const start = new Date(at(10));
      const end = new Date(at(12));
      const replay = shotObservation(definition, 1, 1, { firedAt: end, publishedAt: end, isReplay: true });
      const current = shotObservation(definition, 1, 2, { firedAt: end, publishedAt: end });
      const original = shotObservation(definition, 1, 1, { firedAt: start, publishedAt: start });
      readers.journal.push(replay, current, original);

      expect(readers.observations(source)).toEqual([replay, current, original]);
      const windowed = { ...source, shotWindows: { [laneId(1)]: { after: at(10), before: at(12) } } };
      expect(readers.observations(windowed)).toEqual([current]);
      expect(readers.observations({ ...windowed, frozenShotIds: [] })).toEqual([]);
      expect(
        readers.observations({ ...windowed, shotWindows: { [laneId(1)]: { after: null, before: at(10) } } }),
      ).toEqual([replay, original]);
    });

    it('projects a reset archive from its frozen shots and operations without reading current operations', () => {
      const { definition, readers, projector } = setup('BR60S_FINAL');
      const source = savedSource(registry, 'BR60S_FINAL', [vistaLane(definition, 1, [104, 98])], {
        upstreamConnected: false,
        shotWindows: { [laneId(1)]: { after: null, before: at(10) } },
        frozenShotIds: [shotId(1, 1), shotId(1, 2)],
        frozenOperations: {
          ...noOperations(),
          decisions: [finalDecision(1, 8, 12, true)],
          shootOffShots: [shootOffShot(1, 1, 104)],
        },
      });
      readers.currentOperations = {
        ...noOperations(),
        decisions: [finalDecision(1, 7, 14, true)],
        shootOffShots: [shootOffShot(1, 2, 99)],
      };
      readers.journal.push(
        ...laneShots(definition, 1, [104, 98]),
        // Journaled after the archive froze, although Lane published it before the reset.
        shotObservation(definition, 1, 3),
        shotObservation(definition, 1, 1, {
          shotId: 'lane-1-next-run-1',
          firedAt: new Date(at(12)),
          publishedAt: new Date(at(12)),
        }),
      );
      const operations = vi.spyOn(readers, 'operations');

      const [participant] = project(projector, source);
      expect(operations).not.toHaveBeenCalled();
      expect(participant).toMatchObject({
        status: 'Eliminated · rank 8 · after shot 12',
        dataState: 'stale',
        historyComplete: true,
        clock: null,
      });
      expect(participant!.shots.map((shot) => shot.id)).toEqual([
        shotId(1, 1),
        shotId(1, 2),
        'shoot-off:shoot-off-1-1',
      ]);
    });

    it.each(['absent', 'null'] as const)('refuses a reset archive whose frozen operations are %s', (kind) => {
      const { definition, projector } = setup();
      const source = savedSource(registry, 'BR60S', [vistaLane(definition, 1)], { frozenShotIds: [] });
      if (kind === 'absent') delete source.frozenOperations;

      expect(() => projector.projectParticipants(projector.readInputs(source))).toThrow(missingResetOperations);
    });

    it('shows the Final elimination decision of each Lane unless its registration withdrew the athlete', () => {
      const { definition, readers, projector } = setup('BR60S_FINAL');
      const lanes = [1, 2, 3, 4].map((lane) => vistaLane(definition, lane, Array<number>(12).fill(100)));
      readers.register(3, { entryStatus: 'DNF' });
      readers.currentOperations = {
        ...noOperations(),
        decisions: [finalDecision(1, 4, 12, true), finalDecision(2, 3, 14, false), finalDecision(3, 2, 16, true)],
      };

      expect(project(projector, savedSource(registry, 'BR60S_FINAL', lanes)).map((p) => p.status)).toEqual([
        'Eliminated · rank 4 · after shot 12',
        'Elimination pending · rank 3 · after shot 14',
        'DNF',
        'MATCH',
      ]);
    });

    it('keeps entry and elimination status ahead of a shoot-off without changing its series or clock', () => {
      const { definition, readers, projector } = setup('BR60S_FINAL');
      const lanes = [1, 2].map((i) => vistaLane(definition, i, Array<number>(14).fill(100)));
      readers.register(1, { entryStatus: 'DNF' });
      readers.currentOperations = {
        ...noOperations(),
        decisions: [finalDecision(1, 4, 12, true), finalDecision(2, 3, 14, false)],
        shootOff: shootOff(3, [1, 2], 'AWAITING_RESOLUTION'),
      };
      const participants = project(projector, savedSource(registry, 'BR60S_FINAL', lanes));
      expect(participants.map((p) => p.status)).toEqual(['DNF', 'Elimination pending · rank 3 · after shot 14']);
      for (const participant of participants)
        expect(participant).toMatchObject({ mode: 'shoot-off', currentSeries: 2, clock: null });
    });

    it.each([
      ['ACTIVE', 'Shoot-off'],
      ['AWAITING_RESOLUTION', 'Shoot-off · awaiting resolution'],
    ] as const)('projects an %s shoot-off round with the shoot-off shots of its Lanes', (status, label) => {
      const { definition, readers, projector } = setup('BR60S_FINAL');
      const scoresX10 = Array<number>(24).fill(100);
      const source = savedSource(
        registry,
        'BR60S_FINAL',
        [1, 2, 3].map((lane) => vistaLane(definition, lane, scoresX10)),
      );
      readers.journal.push(...laneShots(definition, 1, scoresX10));
      readers.currentOperations = {
        ...noOperations(),
        shootOff: shootOff(2, [1, 2], status),
        shootOffShots: [shootOffShot(1, 1, 104), shootOffShot(2, 1, 98), shootOffShot(1, 2, 101)],
      };

      // A shoot-off shot is shown in the current stage, in the zero-based series of its round.
      const shootOffView = (lane: number, iteration: number, sequence: number, score: number) =>
        matchShot(`shoot-off:shoot-off-${lane}-${iteration}`, sequence, score, {
          x: 1,
          y: 2,
          mode: 'shoot-off',
          stage: 2,
          series: iteration - 1,
        });

      const { participants, shootOffActive } = projector.projectParticipants(projector.readInputs(source));
      expect(shootOffActive).toBe(true);
      const [first, second, third] = participants;
      // The current series is the zero-based active round; the Final ledger keeps no timer for it.
      expect(first).toMatchObject({ status: label, mode: 'shoot-off', currentStage: 2, currentSeries: 1, clock: null });
      expect(first!.shots).toHaveLength(26);
      expect(first!.shots.slice(24)).toEqual([shootOffView(1, 1, 25, 10.4), shootOffView(1, 2, 26, 10.1)]);
      expect(second).toMatchObject({
        status: label,
        mode: 'shoot-off',
        currentSeries: 1,
        clock: null,
        shots: [shootOffView(2, 1, 1, 9.8)],
      });
      expect(third).toMatchObject({ status: 'MATCH', mode: 'match', currentStage: 2, currentSeries: 13, shots: [] });
      expect(third!.clock).toEqual(stageClock);
    });
  });

  describe('Lane clocks', () => {
    /** The clock of a Lane whose state was published at 20 s, read at `now` seconds. */
    function laneClock(change: (lane: Lane, source: SavedSource) => void, now = 40) {
      const { definition, readers, projector } = setup();
      const lane = vistaLane(definition, 1, [104]);
      lane.competitionState!.publishedAt = at(20);
      const source = savedSource(registry, 'BR60S', [lane]);
      change(lane, source);
      readers.time = Date.parse(at(now));
      return project(projector, source)[0]!.clock;
    }

    it('freezes a safety-stopped Lane at the timer it captured for this competition', () => {
      expect(
        laneClock((lane) => {
          lane.safetyState = safetyStop(1, competitionId);
        }),
      ).toEqual({
        generation: `${sessionId(1)}:${safetyStopId}`,
        revision: Date.parse(at(25)),
        label: 'Stopped',
        state: 'stopped',
        remainingMs: 2_600_000,
        sampledAt: Date.parse(at(20)),
      });
    });

    it.each([
      ['no timer', null],
      ['the timer of another competition', 'c0ffee00-0000-4000-8000-000000000002'],
    ])('shows no clock for a safety stop with %s', (_, timerCompetitionId) => {
      expect(
        laneClock((lane) => {
          lane.safetyState = safetyStop(1, timerCompetitionId);
        }),
      ).toBeNull();
    });

    it('uses the safety stop even when a resumed interruption has its own timer', () => {
      expect(
        laneClock((lane) => {
          lane.safetyState = safetyStop(1, competitionId);
          lane.competitionState!.interruption = interruption('RUNNING_MATCH', { resumeAt: at(30) });
        }),
      ).toMatchObject({ label: 'Stopped', state: 'stopped', remainingMs: 2_600_000 });
    });

    it('shows the range clock once the safety stop is cleared', () => {
      expect(
        laneClock((lane) => {
          lane.safetyState = { ...safetyStop(1, competitionId), status: 'CLEAR' };
        }),
      ).toEqual(stageClock);
    });

    interface InterruptionCase {
      interruption: Interruption;
      published?: number;
      now: number;
      clock: { at: number; label: string; state: string; remainingMs: number };
    }
    it.each<[string, InterruptionCase]>([
      [
        'a paused interruption at its captured time',
        {
          interruption: interruption('PAUSED'),
          now: 40,
          clock: { at: 20, label: 'PAUSED', state: 'stopped', remainingMs: 2_500_000 },
        },
      ],
      [
        'a pending resume at its captured time',
        {
          interruption: interruption('RESUME_PENDING', { resumeAt: at(30), authorizedRemainingSeconds: 2400 }),
          now: 40,
          clock: { at: 20, label: 'RESUME_PENDING', state: 'stopped', remainingMs: 2_500_000 },
        },
      ],
      [
        'an authorized match resume as scheduled until it starts',
        {
          interruption: interruption('RUNNING_MATCH', { resumeAt: at(30), authorizedRemainingSeconds: 2400 }),
          now: 25,
          clock: { at: 20, label: 'Scheduled', state: 'stopped', remainingMs: 2_400_000 },
        },
      ],
      [
        'a resumed match from its resume time',
        {
          interruption: interruption('RUNNING_MATCH', { resumeAt: at(30), authorizedRemainingSeconds: 2400 }),
          now: 40,
          clock: { at: 30, label: 'RUNNING_MATCH', state: 'running', remainingMs: 2_400_000 },
        },
      ],
      [
        'a resumed sighting from the later Lane state',
        {
          interruption: interruption('SIGHTING', { resumeAt: at(30), authorizedRemainingSeconds: 2400 }),
          published: 35,
          now: 40,
          clock: { at: 35, label: 'SIGHTING', state: 'running', remainingMs: 2_395_000 },
        },
      ],
      [
        'a resumed match without an authorized time from its captured time',
        {
          interruption: interruption('RUNNING_MATCH', { resumeAt: at(30) }),
          now: 40,
          clock: { at: 30, label: 'RUNNING_MATCH', state: 'running', remainingMs: 2_500_000 },
        },
      ],
    ])('shows %s', (_, { interruption: value, published = 20, now, clock }) => {
      expect(
        laneClock((lane) => {
          lane.competitionState!.interruption = value;
          lane.competitionState!.publishedAt = at(published);
        }, now),
      ).toEqual({
        generation: `${sessionId(1)}:${interruptionId}`,
        revision: Date.parse(at(clock.at)),
        label: clock.label,
        state: clock.state,
        remainingMs: clock.remainingMs,
        sampledAt: Date.parse(at(clock.at)),
      });
    });

    it.each([
      ['a resumed interruption', interruption('RUNNING_MATCH', { resumeAt: at(30), authorizedRemainingSeconds: 2400 })],
      ['the running range clock', undefined],
    ])('drops %s once the Lane finished', (_, value) => {
      expect(
        laneClock((lane) => {
          lane.competitionState!.phase = 'FINISHED';
          if (value) lane.competitionState!.interruption = value;
        }),
      ).toBeNull();
    });

    it('keeps a paused interruption clock after the Lane finished', () => {
      expect(
        laneClock((lane) => {
          lane.competitionState!.phase = 'FINISHED';
          lane.competitionState!.interruption = interruption('PAUSED');
        }),
      ).toMatchObject({ label: 'PAUSED', state: 'stopped', remainingMs: 2_500_000 });
    });

    it('holds a range timer that has not started yet as scheduled', () => {
      expect(
        laneClock((_, source) => {
          source.competition.activeTimer!.timerStartAt = at(60);
        }, 30),
      ).toEqual({
        generation: `${competitionId}:${at(60)}:1:null`,
        revision: Date.parse(publishedAt),
        label: 'Scheduled',
        state: 'stopped',
        remainingMs: 2_700_000,
        sampledAt: Date.parse(publishedAt),
      });
    });

    it('uses the latest sample when the range starts during Lane projection', () => {
      const { definition, readers, projector } = setup();
      const source = savedSource(registry, 'BR60S', [vistaLane(definition, 1, [104])]);
      source.competition.activeTimer!.timerStartAt = at(30);
      vi.spyOn(readers, 'now')
        .mockReturnValueOnce(Date.parse(at(29)))
        .mockReturnValue(Date.parse(at(30)));
      expect(project(projector, source)[0]!.clock).toEqual({
        ...stageClock,
        generation: `${competitionId}:${at(30)}:1:null`,
        revision: Date.parse(at(30)),
        sampledAt: Date.parse(at(30)),
      });
    });

    it('stops the range clock at the competition finish for a saved Lane', () => {
      expect(
        laneClock((_, source) => {
          finish(source, at(1801));
        }),
      ).toEqual({
        generation: `${competitionId}:${publishedAt}:1:null`,
        revision: Date.parse(at(1801)),
        label: 'Stage',
        state: 'stopped',
        remainingMs: 900_000,
        sampledAt: Date.parse(at(1801)),
      });
    });
  });

  describe('rangeClock', () => {
    /** Two confirmed Lanes of a competition last published 30 s after its stage timer started. */
    function rangeSource() {
      const { definition, projector } = setup();
      const source = savedSource(registry, 'BR60S', [vistaLane(definition, 1), vistaLane(definition, 2)]);
      source.competition.publishedAt = at(31);
      return { projector, source };
    }

    it('runs the stage timer from the competition publication', () => {
      const { projector, source } = rangeSource();
      expect(projector.rangeClock(source, Date.parse(at(40)))).toEqual({
        generation: `${competitionId}:${publishedAt}:1:null`,
        revision: Date.parse(at(31)),
        label: 'Stage',
        state: 'running',
        remainingMs: 2_670_000,
        sampledAt: Date.parse(at(31)),
      });
    });

    it('labels a series timer and names its series in the generation', () => {
      const { projector, source } = rangeSource();
      source.competition.activeTimer = {
        timerScope: 'SERIES',
        timerStartAt: publishedAt,
        timerDurationSeconds: 300,
        stageIndex: 1,
        seriesIndex: 2,
      };
      expect(projector.rangeClock(source, Date.parse(at(40)))).toEqual({
        generation: `${competitionId}:${publishedAt}:1:2`,
        revision: Date.parse(at(31)),
        label: 'Series',
        state: 'running',
        remainingMs: 270_000,
        sampledAt: Date.parse(at(31)),
      });
    });

    it('holds a timer as scheduled until its start time is sampled', () => {
      const { projector, source } = rangeSource();
      source.competition.activeTimer!.timerStartAt = at(60);
      expect(projector.rangeClock(source, Date.parse(at(40)))).toEqual({
        generation: `${competitionId}:${at(60)}:1:null`,
        revision: Date.parse(at(31)),
        label: 'Scheduled',
        state: 'stopped',
        remainingMs: 2_700_000,
        sampledAt: Date.parse(at(31)),
      });
      expect(projector.rangeClock(source, Date.parse(at(60)))).toEqual({
        generation: `${competitionId}:${at(60)}:1:null`,
        revision: Date.parse(at(60)),
        label: 'Stage',
        state: 'running',
        remainingMs: 2_700_000,
        sampledAt: Date.parse(at(60)),
      });
    });

    it('stops at the finish of a competition, without a connected upstream or confirmed Lanes', () => {
      const { projector, source } = rangeSource();
      finish(source, at(1801));
      source.upstreamConnected = false;
      source.confirmedLaneIds = [];
      expect(projector.rangeClock(source, Date.parse(at(4000)))).toEqual({
        generation: `${competitionId}:${publishedAt}:1:null`,
        revision: Date.parse(at(1801)),
        label: 'Stage',
        state: 'stopped',
        remainingMs: 900_000,
        sampledAt: Date.parse(at(1801)),
      });
    });

    it.each<[string, (source: SavedSource) => void]>([
      [
        'a Lane is unconfirmed',
        (source) => {
          source.confirmedLaneIds = [laneId(1)];
        },
      ],
      [
        'the upstream is disconnected',
        (source) => {
          source.upstreamConnected = false;
        },
      ],
      [
        'no timer is active',
        (source) => {
          delete source.competition.activeTimer;
        },
      ],
      [
        'a Lane is interrupted',
        (source) => {
          source.lanes[1]!.competitionState!.interruption = interruption('PAUSED');
        },
      ],
      [
        'a Lane is safety-stopped',
        (source) => {
          source.lanes[1]!.safetyState = safetyStop(2, competitionId);
        },
      ],
      [
        'a finished competition has a safety-stopped Lane',
        (source) => {
          finish(source, at(1801));
          source.lanes[1]!.safetyState = safetyStop(2, competitionId);
        },
      ],
    ])('shows no range clock when %s', (_, change) => {
      const { projector, source } = rangeSource();
      change(source);
      expect(projector.rangeClock(source, Date.parse(at(40)))).toBeNull();
    });

    it('ignores retained STOP and interruption data only for a retired transfer source', () => {
      const { projector, source } = rangeSource();
      source.competition.transferredSourceLaneIds = [laneId(1)];
      source.confirmedLaneIds = [laneId(2)];
      expect(projector.rangeClock(source, Date.parse(at(40)))).toMatchObject({ label: 'Stage', state: 'running' });

      source.lanes[0]!.safetyState = safetyStop(1, competitionId);
      expect(projector.rangeClock(source, Date.parse(at(40)))).toMatchObject({ label: 'Stage', state: 'running' });
      source.lanes[0]!.competitionState!.interruption = interruption('PAUSED');
      expect(projector.rangeClock(source, Date.parse(at(40)))).toMatchObject({ label: 'Stage', state: 'running' });
      source.lanes[1]!.safetyState = safetyStop(2, competitionId);
      expect(projector.rangeClock(source, Date.parse(at(40)))).toBeNull();
    });

    it('still requires confirmation from the replacement and honors its own interruption', () => {
      const { projector, source } = rangeSource();
      source.competition.transferredSourceLaneIds = [laneId(1)];
      source.lanes[0]!.competitionState!.interruption = interruption('PAUSED');
      source.confirmedLaneIds = [laneId(1)];
      expect(projector.rangeClock(source, Date.parse(at(40)))).toBeNull();
      source.confirmedLaneIds = [laneId(2)];
      expect(projector.rangeClock(source, Date.parse(at(40)))).toMatchObject({ state: 'running' });
      source.lanes[1]!.competitionState!.interruption = interruption('PAUSED');
      expect(projector.rangeClock(source, Date.parse(at(40)))).toBeNull();
    });
  });

  describe('ranking', () => {
    it('lists the event board rows by participant with their public totals and classifications', () => {
      const { definition, readers, projector } = setup();
      const source = savedSource(registry, 'BR60S', [vistaLane(definition, 1)], { eventId, eventName: 'Event' });
      [1, 2, 3, 4].forEach((lane) => readers.link(lane));

      expect(
        projector.ranking(
          board('QUALIFICATION', [
            boardRow(1, 1, 600.5),
            // Result 5 has no link to a participant.
            boardRow(5, 2, 590.1, { entryStatus: null }),
            boardRow(4, 3, 580, { entryStatus: 'RPO' }),
            boardRow(2, 0, 0, { entryStatus: 'DNS' }),
            boardRow(3, 0, 575, { classificationCode: 'DSQ' }),
          ]),
          source,
          readers.links,
        ),
      ).toEqual({
        scope: 'Event · QUALIFICATION · all relays',
        kind: 'competition',
        revision: 'board-revision',
        state: 'OFFICIAL',
        rows: [
          { id: athleteId(1), rank: 1, name: 'Athlete 1', affiliation: 'Club 1', total: 600.5, classification: null },
          { id: 'result-5', rank: 2, name: 'Athlete 5', affiliation: 'Club 5', total: 590.1, classification: null },
          { id: athleteId(4), rank: 3, name: 'Athlete 4', affiliation: 'Club 4', total: 580, classification: 'RPO' },
          {
            id: athleteId(2),
            rank: null,
            name: 'Athlete 2',
            affiliation: 'Club 2',
            total: null,
            classification: 'DNS',
          },
          {
            id: athleteId(3),
            rank: null,
            name: 'Athlete 3',
            affiliation: 'Club 3',
            total: null,
            classification: 'DSQ',
          },
        ],
      });
    });

    it.each<[string, Partial<ResultBoardSnapshotDto>, Pick<Ranking, 'kind' | 'state'>]>([
      ['a reference-only board', { referenceOnly: true }, { kind: 'reference', state: 'OFFICIAL' }],
      ['a board in deadline review', { state: 'DEADLINE_REVIEW' }, { kind: 'competition', state: 'REVIEW_REQUIRED' }],
      [
        'a board with a pending protest',
        { state: 'PROTEST_PENDING', protestPending: true },
        { kind: 'competition', state: 'PROTEST_PENDING' },
      ],
    ])('labels an unnamed event by its ID and maps %s', (_, overrides, expected) => {
      const { definition, projector } = setup('BR60S_FINAL');
      const source = savedSource(registry, 'BR60S_FINAL', [vistaLane(definition, 1)], { eventId });
      expect(projector.ranking(board('FINAL', [], overrides), source, [])).toEqual({
        scope: `${eventId} · FINAL · all relays`,
        revision: 'board-revision',
        rows: [],
        ...expected,
      });
    });
  });

  describe('applyPublishedResults and applyResultShots', () => {
    /** A finished competition whose Lanes 1 to 3 recorded 3, 2 and 1 shots; Lane 1 also fired a sighting shot. */
    function publishedSetup(change: (source: SavedSource) => void = () => {}) {
      const { definition, readers, projector } = setup();
      const scoresX10 = [[104, 98, 101], [100, 100], [99]];
      const lanes = scoresX10.map((scores, index) => vistaLane(definition, index + 1, scores));
      const source = savedSource(registry, 'BR60S', lanes, { eventId, eventName: 'Event' });
      finish(source, at(1801));
      change(source);
      readers.journal.push(
        shotObservation(definition, 1, 1, {
          shotId: 'lane-1-sighting-1',
          mode: 'SIGHTING',
          stageIndex: 0,
          scored: false,
          isRecorded: false,
          effectiveScoreX10: 95,
        }),
        ...scoresX10.flatMap((scores, index) => laneShots(definition, index + 1, scores)),
      );
      const participants = project(projector, source);
      const observations = new Map(readers.observations(source).map((shot) => [shot.shotId, shot]));
      return { readers, projector, source, participants, observations };
    }
    const sighting = matchShot('lane-1-sighting-1', 1, 9.5, { mode: 'sighting', stage: 0, recorded: false });

    it('shows the published total, classification and corrected shots of the linked results', () => {
      const { readers, projector, source, participants } = publishedSetup();
      readers.link(1);
      readers.link(2);
      const before = structuredClone(participants);
      expect(before.map((participant) => participant.dataState)).toEqual(['saved', 'saved', 'saved']);

      projector.applyPublishedResults(
        participants,
        projector.readInputs(source),
        board('QUALIFICATION', [boardRow(1, 1, 29.5), boardRow(2, 0, 20, { classificationCode: 'DSQ' })]),
        readers.links,
        [resultProjection(1, [sourceShot(1, 1, 10.4), sourceShot(1, 2, 9, true), sourceShot(1, 3, 10.1)], [29.5])],
      );
      expect(participants).toEqual([
        {
          ...before[0],
          total: 29.5,
          status: 'finished',
          shotCount: 3,
          series: [{ stage: 1, index: 0, total: 29.5 }],
          shots: [
            sighting,
            matchShot(shotId(1, 1), 2, 10.4),
            matchShot(shotId(1, 2), 3, 9, { corrected: true }),
            matchShot(shotId(1, 3), 4, 10.1),
          ],
        },
        // A result without its display projection changes only the total and the status.
        { ...before[1], total: 20, status: 'DSQ' },
        // Lane 3 filed no linked result.
        before[2],
      ]);
    });

    it('uses the first link and board row and only the first projection matching both IDs', () => {
      const { readers, projector, source, participants } = publishedSetup();
      readers.link(1);
      readers.link(2);
      const first = readers.links[0]!;
      const second = readers.links[1]!;
      const links = [first, { ...first, id: second.id }, { ...second, id: 'missing' }, second];
      const results = board('FINAL', [boardRow(1, 2, 25), boardRow(1, 1, 30), boardRow(2, 1, 40)]);
      const before = structuredClone(participants[1]);
      projector.applyPublishedResults(participants, projector.readInputs(source), results, links, [
        resultProjection(2, [], [40], { participantId: first.participantId }),
        resultProjection(1, [], [15], { participantId: second.participantId }),
        resultProjection(1, [], [25]),
        resultProjection(1, [], [30], { status: 'eliminated' }),
      ]);
      expect(participants[0]).toMatchObject({ total: 25, status: 'finished', series: [{ total: 25 }] });
      expect(participants[1]).toEqual(before);

      const ranking = projector.ranking(results, source, readers.links)!;
      for (const row of ranking.rows) row.rank = null;
      projector.applyDeclaredPlacings(ranking, results, links);
      expect(ranking.rows.map(({ id, rank }) => [id, rank])).toEqual([
        [athleteId(1), 2],
        [athleteId(1), 2],
        [athleteId(2), null],
      ]);
    });

    it('uses the first Lane score even when only a later duplicate has the finish record', () => {
      const { readers, projector, source, participants } = publishedSetup();
      readers.link(1);
      source.lanes.unshift({ ...source.lanes[0]!, score: null });
      projector.applyPublishedResults(
        participants,
        projector.readInputs(source),
        board('QUALIFICATION', [boardRow(1, 1, 10.4)]),
        readers.links,
        [resultProjection(1, [sourceShot(1, 1, 10.4)], [10.4])],
      );
      expect(participants[0]!.shotCount).toBeNull();
    });

    it('keeps a classification over the status of the result projection', () => {
      const { readers, projector, source, participants } = publishedSetup();
      readers.link(1);
      projector.applyPublishedResults(
        participants,
        projector.readInputs(source),
        board('QUALIFICATION', [boardRow(1, 0, 30.3, { classificationCode: 'DQB' })]),
        readers.links,
        [resultProjection(1, [sourceShot(1, 1, 10.4), sourceShot(1, 2, 9.8), sourceShot(1, 3, 10.1)], [30.3])],
      );
      expect(participants[0]).toMatchObject({ total: 30.3, status: 'DQB' });
    });

    it('shows a source shot the corrected result drops as unrecorded and corrected', () => {
      const { projector, source, participants, observations } = publishedSetup();
      const [participant] = participants;
      projector.applyResultShots(
        participant!,
        resultProjection(1, [sourceShot(1, 1, 10.4), sourceShot(1, 3, 10.1)], [20.5]),
        source,
        observations,
      );
      expect(participant).toMatchObject({ shotCount: 2, historyComplete: true });
      // Result shots take the positions of the corrected result, so shot 3 moves to the second position.
      expect(participant!.shots).toEqual([
        sighting,
        matchShot(shotId(1, 1), 2, 10.4),
        matchShot(shotId(1, 3), 3, 10.1),
        matchShot(shotId(1, 2), 4, 9.8, { recorded: false, corrected: true }),
      ]);
    });

    it('adds an inserted corrected shot without coordinates and marks the history incomplete', () => {
      const { projector, source, participants, observations } = publishedSetup();
      const [participant] = participants;
      projector.applyResultShots(
        participant!,
        resultProjection(
          1,
          [
            sourceShot(1, 1, 10.4),
            sourceShot(1, 2, 9.8),
            sourceShot(1, 3, 10.1),
            { score: 9.5, sourceShotId: null, sourceShotIndex: null, corrected: true },
          ],
          [39.8],
        ),
        source,
        observations,
      );
      expect(participant).toMatchObject({ shotCount: 4, historyComplete: false });
      expect(participant!.shots).toEqual([
        sighting,
        matchShot(shotId(1, 1), 2, 10.4),
        matchShot(shotId(1, 2), 3, 9.8),
        matchShot(shotId(1, 3), 4, 10.1),
        matchShot('result-1:corrected:3', 5, 9.5, { x: null, y: null, corrected: true }),
      ]);
    });

    it('links result shots known only by their original position to the saved finish shots', () => {
      const { projector, source, participants, observations } = publishedSetup();
      const [participant] = participants;
      const before = structuredClone(participant!);
      projector.applyResultShots(
        participant!,
        resultProjection(
          1,
          [10.4, 9.8, 10.1].map((score, index) => ({
            score,
            sourceShotId: null,
            sourceShotIndex: index,
            corrected: false,
          })),
          [30.3],
        ),
        source,
        observations,
      );
      expect(participant).toEqual(before);
    });

    it('keeps both observations when two recorded shots claim the same original position', () => {
      const { projector, source, participants, observations } = publishedSetup();
      const participant = participants[0]!;
      const second = observations.get(shotId(1, 2))!;
      observations.set(second.shotId, { ...second, shotNumberInSeries: 1 });
      projector.applyResultShots(
        participant,
        resultProjection(
          1,
          [{ score: 9.9, sourceShotId: null, sourceShotIndex: 0, corrected: true }, sourceShot(1, 3, 10.1)],
          [20],
        ),
        source,
        observations,
      );
      expect(participant).toMatchObject({ shotCount: 2, historyComplete: false });
      expect(participant.shots).toEqual([
        sighting,
        matchShot('result-1:corrected:0', 2, 9.9, { x: null, y: null, corrected: true }),
        matchShot(shotId(1, 3), 3, 10.1),
        matchShot(shotId(1, 1), 4, 10.4),
        matchShot(shotId(1, 2), 5, 9.8),
      ]);
    });

    it('does not infer an official shot count when the saved score covers fewer positions than it claims', () => {
      const { projector, source, participants, observations } = publishedSetup();
      const participant = participants[0]!;
      const lane = source.lanes[0]!;
      const incomplete = { ...lane, score: { ...lane.score!, totalShotCount: 4 } };
      const original = structuredClone(participant);
      projector.applyResultShots(
        participant,
        resultProjection(1, [sourceShot(1, 1, 10.4), sourceShot(1, 2, 9.8), sourceShot(1, 3, 10.1)], [30.3]),
        { ...source, lanes: [incomplete] },
        observations,
      );
      expect(participant).toEqual({ ...original, shotCount: null });
    });

    it('cannot link result shots by position without the Lane finish snapshot', () => {
      const { projector, source, participants, observations } = publishedSetup((saved) => {
        delete saved.lanes[0]!.score!.finalSnapshotCommandId;
      });
      const [participant] = participants;
      const before = structuredClone(participant!);
      expect(before.dataState).toBe('stale');
      projector.applyResultShots(
        participant!,
        resultProjection(
          1,
          [10.4, 9.8, 10.1].map((score, index) => ({
            score,
            sourceShotId: null,
            sourceShotIndex: index,
            corrected: false,
          })),
          [30.3],
        ),
        source,
        observations,
      );
      // The unlinked result shots are left out and the journal shots stay as they are.
      expect(participant).toEqual({ ...before, shotCount: null, historyComplete: false });
    });

    it('leaves the shot count unknown for a padded result shot with no source', () => {
      const { projector, source, participants, observations } = publishedSetup();
      const [participant] = participants;
      projector.applyResultShots(
        participant!,
        resultProjection(
          1,
          [
            sourceShot(1, 1, 10.4),
            sourceShot(1, 2, 9.8),
            sourceShot(1, 3, 10.1),
            { score: 0, sourceShotId: null, sourceShotIndex: null, corrected: false },
          ],
          [30.3],
        ),
        source,
        observations,
      );
      expect(participant).toMatchObject({ shotCount: null, historyComplete: false });
      expect(participant!.shots).toEqual([
        sighting,
        matchShot(shotId(1, 1), 2, 10.4),
        matchShot(shotId(1, 2), 3, 9.8),
        matchShot(shotId(1, 3), 4, 10.1),
      ]);
    });

    it('rejects result shots beyond the competition definition', () => {
      const { projector, source, participants, observations } = publishedSetup();
      const inserted = { score: 10, sourceShotId: null, sourceShotIndex: null, corrected: true };
      expect(() =>
        projector.applyResultShots(
          participants[0]!,
          resultProjection(
            1,
            Array.from({ length: 61 }, () => inserted),
            [],
          ),
          source,
          observations,
        ),
      ).toThrow('Result shots exceed the selected competition definition');
    });

    it('rejects a result that counts one source shot twice', () => {
      const { projector, source, participants, observations } = publishedSetup();
      expect(() =>
        projector.applyResultShots(
          participants[0]!,
          resultProjection(1, [sourceShot(1, 1, 10.4), sourceShot(1, 1, 10.4)], [20.8]),
          source,
          observations,
        ),
      ).toThrow('A corrected source shot cannot be counted twice');
    });
  });

  describe('applyDeclaredPlacings', () => {
    it('orders the relay rows by the declared Final placings and revises the ranking', () => {
      const { readers, projector } = setup('BR60S_FINAL');
      [1, 2, 4].forEach((lane) => readers.link(lane));
      const row = (lane: number, rank: number | null, total: number | null, classification: string | null = null) => ({
        id: athleteId(lane),
        rank,
        name: `Athlete ${lane}`,
        affiliation: null,
        total,
        classification,
      });
      const ranking: Ranking = {
        scope: 'Final · current competition only',
        kind: 'live',
        revision: 'live-revision',
        state: 'DRAFT',
        rows: [row(1, null, 250.1), row(2, null, 249.8), row(3, 3, 200), row(4, null, null, 'DNS')],
      };

      projector.applyDeclaredPlacings(
        ranking,
        board('FINAL', [boardRow(1, 2, 250.1), boardRow(2, 1, 249.8), boardRow(4, 0, 0, { entryStatus: 'DNS' })]),
        readers.links,
      );
      // Lane 3 has no declared placing and keeps its live elimination rank.
      const expected = {
        scope: 'Final · current competition only',
        kind: 'live',
        state: 'DRAFT',
        rows: [row(2, 1, 249.8), row(1, 2, 250.1), row(3, 3, 200), row(4, null, null, 'DNS')],
      };
      expect(ranking).toEqual({ ...expected, revision: vistaDigest({ ...expected, revision: '' }) });
    });
  });

  describe('liveRanking', () => {
    const rows = (ranking: VistaSnapshot['ranking']) => ranking!.rows.map((row) => [row.id, row.rank, row.total]);

    it('ranks live totals and leaves classified, unscored and undecided tied participants unranked', () => {
      const { definition, readers, projector } = setup();
      const scoresX10 = [[104, 98, 101], [104, 104, 102], [101, 101, 101], [109], [100], [100]];
      const lanes = scoresX10.map((scores, index) => vistaLane(definition, index + 1, scores));
      lanes[0]!.assignment!.athlete!.name = 'Zed Athlete';
      lanes[2]!.assignment!.athlete!.name = 'Amy Athlete';
      lanes[5]!.score!.sessionId = sessionId(9);
      readers.register(4, { entryStatus: 'DNS' });
      readers.register(5, { entryStatus: 'RPO' });
      const source = savedSource(registry, 'BR60S', lanes);

      const ranking = projector.liveRanking(project(projector, source), projector.readInputs(source));
      // The tie at 30.3 lacks the series countback, so it stays unranked in display order.
      const expected = {
        scope: '10m Beam Rifle 60 Shots Standing · Qualification · c0ffee00 · current competition only',
        kind: 'live',
        state: 'DRAFT',
        rows: [
          { id: athleteId(2), rank: 1, name: 'Athlete 2', affiliation: null, total: 31, classification: null },
          { id: athleteId(3), rank: null, name: 'Amy Athlete', affiliation: null, total: 30.3, classification: null },
          { id: athleteId(1), rank: null, name: 'Zed Athlete', affiliation: null, total: 30.3, classification: null },
          {
            id: athleteId(4),
            rank: null,
            name: 'Athlete 4',
            affiliation: 'Club 4',
            total: null,
            classification: 'DNS',
          },
          { id: athleteId(5), rank: null, name: 'Athlete 5', affiliation: 'Club 5', total: 10, classification: 'RPO' },
          { id: athleteId(6), rank: null, name: 'Athlete 6', affiliation: null, total: null, classification: null },
        ],
      };
      expect(ranking).toEqual({ ...expected, revision: vistaDigest({ ...expected, revision: '' }) });
    });

    it('breaks complete ties by series countback and shares the rank of an exact tie', () => {
      const { definition, projector } = setup();
      const all = Array<number>(60).fill(100);
      const firstSeriesLower = all.map((score, index) => (index === 0 ? 90 : score));
      const lastSeriesLower = all.map((score, index) => (index === 59 ? 90 : score));
      const source = savedSource(registry, 'BR60S', [
        vistaLane(definition, 1, firstSeriesLower),
        vistaLane(definition, 2, lastSeriesLower),
        vistaLane(definition, 3, firstSeriesLower),
        vistaLane(definition, 4, all),
      ]);

      expect(rows(projector.liveRanking(project(projector, source), projector.readInputs(source)))).toEqual([
        [athleteId(4), 1, 600],
        [athleteId(1), 2, 599],
        [athleteId(3), 2, 599],
        [athleteId(2), 4, 599],
      ]);
    });

    it('breaks a full-ring tie by the inner tens of the journal shots', () => {
      const { definition, readers, projector } = setup('BP60');
      const scoresX10 = Array<number>(60).fill(100);
      const source = savedSource(registry, 'BP60', [
        vistaLane(definition, 1, scoresX10),
        vistaLane(definition, 2, scoresX10),
      ]);
      expect(rows(projector.liveRanking(project(projector, source), projector.readInputs(source)))).toEqual([
        [athleteId(1), null, 600],
        [athleteId(2), null, 600],
      ]);

      readers.journal.push(
        ...laneShots(definition, 1, scoresX10).map((shot, index) => ({ ...shot, innerTen: index < 1 })),
        ...laneShots(definition, 2, scoresX10).map((shot, index) => ({ ...shot, innerTen: index < 2 })),
      );
      expect(rows(projector.liveRanking(project(projector, source), projector.readInputs(source)))).toEqual([
        [athleteId(2), 1, 600],
        [athleteId(1), 2, 600],
      ]);
    });

    it('retains all deliveries in order for a tie and rechecks the evidence on the next ranking', () => {
      const { definition, readers, projector } = setup('BP60');
      const scores = Array<number>(60).fill(100);
      const source = savedSource(registry, 'BP60', [
        vistaLane(definition, 1, scores),
        vistaLane(definition, 2, scores),
      ]);
      const original = laneShots(definition, 2, scores);
      const first = original[0]!;
      readers.journal.push(
        ...laneShots(definition, 1, scores),
        { ...first, calculatedScoreAvailable: false },
        ...original.slice(1),
      );
      const participants = project(projector, source);
      const rank = () => rows(projector.liveRanking(participants, projector.readInputs(source)));
      expect(rank()).toEqual([
        [athleteId(1), 1, 600],
        [athleteId(2), 1, 600],
      ]);

      // The first delivery with a calculated score supplies the inner ten, even after another replay.
      readers.journal.push({ ...first, isReplay: true, innerTen: true }, { ...first, isReplay: true });
      expect(rank()).toEqual([
        [athleteId(2), 1, 600],
        [athleteId(1), 2, 600],
      ]);
    });

    it('only reads tie evidence when needed and uses the first official result per participant', () => {
      const { definition, projector } = setup();
      const lanes = [vistaLane(definition, 1, [104, 98, 101]), vistaLane(definition, 2, [100, 100, 100])];
      const source = savedSource(registry, 'BR60S', lanes);
      const participants = project(projector, source);
      const inputs = projector.readInputs(source);
      const first = resultProjection(1, [], [5, 5, 5, 5, 5, 5.3]);
      const next = [5.3, 5, 5, 5, 5, 5];
      const projections = [first, resultProjection(1, [], next), resultProjection(2, [], next)];
      const readId = vi.fn(() => athleteId(1));
      const readLanes = vi.fn(() => lanes);
      const readShot = vi.fn(() => shotId(1, 1));
      const observation = shotObservation(definition, 1, 1);
      inputs.observations.push(observation);
      Object.defineProperty(first, 'participantId', { get: readId });
      Object.defineProperty(source, 'lanes', { get: readLanes });
      Object.defineProperty(observation, 'shotId', { get: readShot });

      projector.liveRanking(participants, inputs, projections);
      expect(readId).not.toHaveBeenCalled();
      participants[1]!.total = participants[0]!.total;
      expect(rows(projector.liveRanking(participants, inputs, projections))).toEqual([
        [athleteId(1), 1, 30.3],
        [athleteId(2), 2, 30.3],
      ]);
      expect(readLanes).not.toHaveBeenCalled();
      expect(readShot).not.toHaveBeenCalled();
    });

    it('compares and orders participants by the official result projections', () => {
      const { definition, projector } = setup();
      const lanes = [vistaLane(definition, 1, [104, 98, 101]), vistaLane(definition, 2, [101, 101, 101])];
      lanes[0]!.assignment!.athlete!.name = 'Zed Athlete';
      lanes[1]!.assignment!.athlete!.name = 'Amy Athlete';
      const source = savedSource(registry, 'BR60S', lanes);
      const participants = project(projector, source);

      expect(
        rows(
          projector.liveRanking(participants, projector.readInputs(source), [
            resultProjection(1, [], [5, 5, 5, 5, 5, 5.3]),
            resultProjection(2, [], [5.3, 5, 5, 5, 5, 5]),
          ]),
        ),
      ).toEqual([
        [athleteId(1), 1, 30.3],
        [athleteId(2), 2, 30.3],
      ]);
      // An undecided tie is shown in the order of the result family names.
      expect(
        rows(
          projector.liveRanking(participants, projector.readInputs(source), [
            resultProjection(1, [], [30.3], { familyName: 'Aaron' }),
            resultProjection(2, [], [30.3], { familyName: 'Zoe' }),
          ]),
        ),
      ).toEqual([
        [athleteId(1), null, 30.3],
        [athleteId(2), null, 30.3],
      ]);
    });

    it('uses the last Final decision per Lane for both status and live rank on each projection', () => {
      const { definition, readers, projector } = setup('BR60S_FINAL');
      const source = savedSource(registry, 'BR60S_FINAL', [vistaLane(definition, 1, Array<number>(14).fill(100))]);
      const decisions = [finalDecision(1, 4, 12, true), finalDecision(1, 3, 14, false)];
      readers.currentOperations = { ...noOperations(), decisions };
      const inputs = projector.readInputs(source);
      const pending = projector.projectParticipants(inputs).participants;
      expect(pending[0]?.status).toBe('Elimination pending · rank 3 · after shot 14');
      expect(rows(projector.liveRanking(pending, inputs))).toEqual([[athleteId(1), null, 140]]);

      decisions.push(finalDecision(1, 3, 14, true));
      expect(rows(projector.liveRanking(pending, inputs))).toEqual([[athleteId(1), null, 140]]);
      const acknowledged = projector.projectParticipants(inputs).participants;
      expect(acknowledged[0]?.status).toBe('Eliminated · rank 3 · after shot 14');
      expect(rows(projector.liveRanking(acknowledged, inputs))).toEqual([[athleteId(1), 3, 140]]);
    });

    it('ranks a Final participant only by an acknowledged elimination', () => {
      const { definition, readers, projector } = setup('BR60S_FINAL');
      const source = savedSource(registry, 'BR60S_FINAL', [
        vistaLane(definition, 1, Array<number>(14).fill(104)),
        vistaLane(definition, 2, Array<number>(14).fill(100)),
        vistaLane(definition, 3, Array<number>(12).fill(99)),
      ]);
      readers.currentOperations = {
        ...noOperations(),
        decisions: [finalDecision(3, 3, 12, true), finalDecision(2, 2, 14, false)],
      };

      expect(rows(projector.liveRanking(project(projector, source), projector.readInputs(source)))).toEqual([
        [athleteId(1), null, 145.6],
        [athleteId(2), null, 140],
        [athleteId(3), 3, 118.8],
      ]);
    });
  });

  describe('publicScores', () => {
    function canonicalSnapshot(
      source: SavedSource,
      participants: VistaParticipant[],
      ranking: VistaSnapshot['ranking'],
      eventRanking: VistaSnapshot['ranking'],
    ): CanonicalSnapshot {
      return {
        protocolVersion: 1,
        sourceId: 'director-test',
        subjectId: competitionId,
        generation: 'generation',
        revision: 1,
        capturedAt: Date.parse(publishedAt),
        label: 'Label',
        phase: source.competition.phase,
        finished: false,
        definition: source.definition!,
        participants,
        clock: null,
        ranking,
        eventRanking,
      };
    }

    it('withholds the totals of a participant whose status withholds the score', () => {
      const { definition, readers, projector } = setup();
      const source = savedSource(registry, 'BR60S', [
        vistaLane(definition, 1, [104, 98]),
        vistaLane(definition, 2, [100]),
      ]);
      readers.register(1, { entryStatus: 'DSQ' });
      readers.journal.push(...laneShots(definition, 1, [104, 98]), ...laneShots(definition, 2, [100]));
      const participants = project(projector, source);

      const result = projector.publicScores(canonicalSnapshot(source, participants, null, null));
      expect(result.participants[0]).toEqual({
        ...participants[0],
        total: null,
        series: [{ stage: 1, index: 0, total: null }],
      });
      // The shots keep their scores; only the totals are withheld.
      expect(result.participants[0]!.shots.map((shot) => shot.score)).toEqual([10.4, 9.8]);
      expect(result.participants[1]).toBe(participants[1]);
      expect(result).toMatchObject({ ranking: null, eventRanking: null });
    });

    it('withholds ranking totals of withheld classifications and revises only a changed ranking', () => {
      const { definition, projector } = setup();
      const source = savedSource(registry, 'BR60S', [vistaLane(definition, 1)]);
      const row = (lane: number, rank: number | null, total: number | null, classification: string | null) => ({
        id: athleteId(lane),
        rank,
        name: `Athlete ${lane}`,
        affiliation: null,
        total,
        classification,
      });
      const legacy: Ranking = {
        scope: 'Event · QUALIFICATION · all relays',
        kind: 'competition',
        revision: 'legacy',
        state: 'OFFICIAL',
        rows: [row(1, null, 600, 'AD_DSQ'), row(2, 1, 590, null), row(3, null, 580, 'RPO')],
      };
      const current: Ranking = { ...legacy, revision: 'current', rows: [row(1, null, null, 'AD_DSQ')] };

      const result = projector.publicScores(canonicalSnapshot(source, [], legacy, current));
      const rows = [row(1, null, null, 'AD_DSQ'), row(2, 1, 590, null), row(3, null, 580, 'RPO')];
      expect(result.ranking).toEqual({ ...legacy, rows, revision: vistaDigest({ ...legacy, rows, revision: '' }) });
      expect(result.eventRanking).toBe(current);
    });
  });
});
