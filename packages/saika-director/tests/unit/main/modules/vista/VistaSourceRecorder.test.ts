// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { describe, expect, it, onTestFinished } from 'vitest';

import { SqliteCompetitionShotJournal } from '@/main/modules/mqtt/infra/SqliteCompetitionShotJournal';
import { VistaObservedSessions } from '@/main/modules/vista/application/VistaObservedSessions';
import { VistaSourceHistory } from '@/main/modules/vista/application/VistaSourceHistory';
import { VistaSourceRecorder } from '@/main/modules/vista/application/VistaSourceRecorder';
import { SqliteVistaSourceStore } from '@/main/modules/vista/infra/SqliteVistaSourceStore';

import { migratedDatabase, seedChampionship, seedEvent, seedParticipant } from '../../../../helpers/database';
import {
  championshipId,
  competitionId,
  control,
  eventId,
  fire,
  laneId,
  participantId,
  publishedAt,
  sessionId,
  shot,
  vistaRecordSources,
} from '../../../../helpers/vista/directorVistaFixture';
import { savedSource, vistaRegistry } from '../../../../helpers/vista/vistaProjectionReaders';

const registry = vistaRegistry();
const later = '2026-09-11T00:00:01.000001Z';

function openRecorder() {
  const db = migratedDatabase();
  onTestFinished(() => {
    db.close();
  });
  const store = new SqliteVistaSourceStore(db);
  const journal = new SqliteCompetitionShotJournal(db);
  const history = new VistaSourceHistory(vistaRecordSources(db), registry, journal, () => Date.parse(publishedAt));
  const recorder = new VistaSourceRecorder(store, history);
  return { db, store, recorder, journal, history };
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
  it('skips unchanged observations and keeps the last published snapshot when the source changes', () => {
    const { db, store, recorder } = openRecorder();
    const snapshot = control(registry);
    recorder.observe(snapshot);
    store.saveSnapshot(competitionId, '{"published":true}', 7);
    const changes = db.prepare('SELECT total_changes() AS count');
    const before = changes.get();
    recorder.observe(structuredClone(snapshot));
    expect(changes.get()).toEqual(before);

    snapshot.lanes[0]!.laneAlias = 'Reserve "A"';
    recorder.observe(snapshot);
    expect(store.row(competitionId)).toMatchObject({
      source: { lanes: [{ laneAlias: 'Reserve "A"' }] },
      snapshot_json: '{"published":true}',
      revision: 7,
    });
    const after = changes.get();
    recorder.observe(structuredClone(snapshot));
    expect(changes.get()).toEqual(after);
  });

  it('scopes late deliveries by first publication without loading the original messages for display', () => {
    const { store, recorder, journal, history } = openRecorder();
    const match = control(registry);
    fire(match);
    recorder.observe(match);
    const saved = store.row(competitionId)!.source;
    const original = shot();
    const after = new Date('2026-09-11T00:00:02Z');
    const next = { ...shot(), firedAt: after, publishedAt: after, observedAt: after };
    journal.append(original);
    journal.append({ ...original, id: randomUUID(), isReplay: true, observedAt: after, publishedAt: after });
    journal.append(next);

    const archived = history.observations({ ...saved, shotWindows: { [laneId]: { after: null, before: later } } });
    expect(archived.map((entry) => entry.shotId)).toEqual([original.shotId, original.shotId]);
    expect(archived[0]).not.toHaveProperty('payloadJson');
    const current = history.observations({ ...saved, shotWindows: { [laneId]: { after: later, before: null } } });
    expect(current.map((entry) => entry.shotId)).toEqual([next.shotId]);
  });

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

  it('clears only the reset sessions across series without changing the archive', () => {
    const lane = control(registry).lanes[0]!;
    const reset = (id: string) => ({
      ...lane,
      competitionState: { ...lane.competitionState!, sessionId: id },
      score: { ...lane.score!, sessionId: id },
    });
    const previous = savedSource(registry, 'AR60', [], {
      sessionHistory: { a: ['old', 'a'], 'b:1': ['prior', 'b:1'], ab: ['other', 'ab'] },
      observedSeriesCounts: { 'a:0:0': 10, 'a:0:1': 4, 'ab:0:0': 8, 'b:1:0:0': 3, 'b:10:0:0': 2 },
    });
    const archive = structuredClone(previous);
    const fields = new VistaObservedSessions(previous, [reset('a'), reset('b:1'), reset('a')], []).fields();
    expect(fields.sessionHistory).toEqual({ a: ['a'], 'b:1': ['b:1'], ab: ['other', 'ab'] });
    expect(fields.observedSeriesCounts).toEqual({ 'ab:0:0': 8, 'b:10:0:0': 2 });
    expect(previous).toEqual(archive);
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

  it('updates event labels only when the assigned athletes identify a single event', () => {
    const { db, recorder, store } = openRecorder();
    const secondEvent = randomUUID();
    const teammate = randomUUID();
    const other = randomUUID();
    seedChampionship(db, { id: championshipId, name: 'Championship', date: '2026-09-11', venue: 'Range' });
    for (const [id, name] of [
      [eventId, 'First event'],
      [secondEvent, 'Second event'],
    ] as const)
      seedEvent(db, { id, championship_id: championshipId, name, event_type: 'BR60S', round: 'Qualification' });
    seedParticipant(db, { id: participantId, event_id: eventId, player_name: 'Athlete' });
    seedParticipant(db, { id: teammate, event_id: eventId, player_name: 'Teammate' });
    seedParticipant(db, { id: other, event_id: secondEvent, player_name: 'Other' });

    const snapshot = control(registry);
    const first = snapshot.lanes[0]!;
    const second = structuredClone(first);
    second.laneId = randomUUID();
    second.firingPointNumber = 2;
    second.competitionState!.laneId = second.laneId;
    second.competitionState!.sessionId = randomUUID();
    second.score!.laneId = second.laneId;
    second.score!.sessionId = second.competitionState!.sessionId;
    second.assignment!.laneId = second.laneId;
    second.assignment!.athlete!.id = teammate;
    snapshot.competitions[0]!.laneIds.push(second.laneId);
    snapshot.lanes.push(second);
    recorder.observe(snapshot);
    expect(store.row(competitionId)?.source).toMatchObject({ eventId, eventName: 'First event' });

    first.assignment!.athlete!.id = other;
    first.assignment!.publishedAt = later;
    recorder.observe(snapshot);
    expect(store.row(competitionId)?.source).toMatchObject({ eventId, eventName: 'First event' });
    snapshot.competitions[0]!.laneIds = [first.laneId];
    recorder.observe(snapshot);
    expect(store.row(competitionId)?.source).toMatchObject({ eventId: secondEvent, eventName: 'Second event' });
  });

  it('keeps the original definition and reports a conflicting competition type', () => {
    const { recorder, store } = openRecorder();
    recorder.observe(control(registry));
    const saved = store.row(competitionId)!.source.definition;
    expect(saved).not.toBeNull();
    recorder.observe(control(registry, 'BP60'));
    expect(store.row(competitionId)?.source).toMatchObject({
      definition: saved,
      reason: 'The definition changed within this competition',
    });
  });

  it('accepts a correction at the same publication time but ignores an older fraction of a millisecond', () => {
    const { store, recorder } = openRecorder();
    const snapshot = control(registry);
    const assignment = snapshot.lanes[0]!.assignment!;
    assignment.publishedAt = later;
    recorder.observe(snapshot);
    assignment.athlete!.name = 'Corrected';
    recorder.observe(snapshot);
    expect(store.row(competitionId)?.source.lanes[0]?.assignment?.athlete?.name).toBe('Corrected');

    assignment.publishedAt = '2026-09-11T00:00:01.0000009Z';
    assignment.athlete!.name = 'Delayed';
    recorder.observe(snapshot);
    expect(store.row(competitionId)?.source.lanes[0]?.assignment?.athlete?.name).toBe('Corrected');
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
