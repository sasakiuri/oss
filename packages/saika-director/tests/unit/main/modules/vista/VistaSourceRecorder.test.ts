// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { describe, expect, it, onTestFinished } from 'vitest';

import { SqliteCompetitionShotJournal } from '@/main/modules/mqtt/infra/SqliteCompetitionShotJournal';
import { VistaSourceHistory } from '@/main/modules/vista/application/VistaSourceHistory';
import { VistaSourceRecorder } from '@/main/modules/vista/application/VistaSourceRecorder';
import { SqliteVistaSourceStore } from '@/main/modules/vista/infra/SqliteVistaSourceStore';

import { migratedDatabase } from '../../../../helpers/database';
import {
  competitionId,
  control,
  fire,
  laneId,
  publishedAt,
  sessionId,
  vistaRecordSources,
} from '../../../../helpers/vista/directorVistaFixture';
import { vistaRegistry } from '../../../../helpers/vista/vistaProjectionReaders';

const registry = vistaRegistry();
const later = '2026-09-11T00:00:01.000001Z';

function openRecorder() {
  const db = migratedDatabase();
  onTestFinished(() => {
    db.close();
  });
  const store = new SqliteVistaSourceStore(db);
  const history = new VistaSourceHistory(vistaRecordSources(db), registry, new SqliteCompetitionShotJournal(db), () =>
    Date.parse(publishedAt),
  );
  const recorder = new VistaSourceRecorder(store, history);
  return { store, recorder };
}

function recordedMatch() {
  const { store, recorder } = openRecorder();
  const match = control(registry);
  fire(match);
  recorder.observe(match);
  const reset = control(registry);
  reset.competitions[0]!.publishedAt = later;
  reset.lanes[0]!.competitionState!.publishedAt = later;
  reset.lanes[0]!.score!.publishedAt = later;
  return { store, recorder, match, reset };
}

describe('recording Vista Lane updates', () => {
  it('keeps a nonzero score until the reset in that same session is acknowledged', () => {
    const { store, recorder, reset } = recordedMatch();
    recorder.observe(reset);
    expect(store.sources()).toMatchObject([
      {
        id: competitionId,
        source: {
          reason: expect.stringContaining('unconfirmed Lane session replacement'),
          confirmedLaneIds: [],
          lanes: [{ score: { sessionId, totalShotCount: 1 } }],
        },
      },
    ]);

    const commandId = randomUUID();
    recorder.observe({
      ...reset,
      lastCommand: {
        commandId,
        action: 'reset-session',
        competitionId,
        success: true,
        lanes: [{ laneId, status: 'done' }],
      },
    });
    const [archived, current] = store.sources();
    expect(archived?.source).toMatchObject({
      reason: null,
      lanes: [{ score: { sessionId, totalShotCount: 1 } }],
      shotWindows: { [laneId]: { after: null, before: later } },
    });
    expect(current?.source).toMatchObject({
      resetCommandId: commandId,
      reason: null,
      confirmedLaneIds: [laneId],
      lanes: [{ score: { sessionId, totalShotCount: 0 } }],
      shotWindows: { [laneId]: { after: later, before: null } },
    });
    expect(current?.source.observedSeriesCounts).toEqual({ [`${sessionId}:0:0`]: 0 });
  });

  it('continues a saved preparation session without claiming its unobserved end', () => {
    const { recorder, store } = openRecorder();
    const snapshot = control(registry);
    recorder.observe(snapshot);
    // A saved Lane can lack a link to its earlier sessions. No completion notification follows.
    const previous = store.row(competitionId)!.source;
    expect(previous.observedFromStart).toEqual([sessionId]);
    store.saveSource(competitionId, { ...previous, sessionHistory: {} });

    fire(snapshot);
    const matchId = randomUUID();
    snapshot.lanes[0]!.competitionState!.sessionId = matchId;
    snapshot.lanes[0]!.score!.sessionId = matchId;
    recorder.observe(snapshot);

    const current = store.row(competitionId)!.source;
    expect(current.reason).toBeNull();
    expect(current.sessionHistory[matchId]).toEqual([sessionId, matchId]);
    expect(current.observedFromStart).toEqual([sessionId]);
    expect(current.observedSeriesCounts[`${matchId}:1:0`]).toBe(1);
  });

  it('displays the saved score without confirming the Lane until both streams arrive', () => {
    const { store, recorder, match } = recordedMatch();
    const lane = match.lanes[0]!;
    recorder.observe({ ...match, lanes: [{ ...lane, score: null }] });
    expect(store.row(competitionId)?.source).toMatchObject({
      confirmedLaneIds: [],
      lanes: [{ score: { totalShotCount: 1 } }],
    });
    recorder.observe(match);
    expect(store.row(competitionId)?.source.confirmedLaneIds).toEqual([laneId]);
  });
});
