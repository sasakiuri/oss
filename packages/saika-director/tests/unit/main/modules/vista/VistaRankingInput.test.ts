// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { createRankingInputReader } from '@/main/modules/vista/application/VistaRankingInput';
import { VistaSnapshotProjector } from '@/main/modules/vista/application/VistaSnapshotProjector';

import {
  InMemoryVistaReaders,
  laneShots,
  savedSource,
  shotId,
  vistaDefinition,
  vistaLane,
  vistaRegistry,
} from '../../../../helpers/vista/vistaProjectionReaders';

const registry = vistaRegistry();

function fourShots() {
  const definition = vistaDefinition(registry, 'BR60S');
  const scores = [100, 101, 102, 103];
  const source = savedSource(registry, 'BR60S', [vistaLane(definition, 1, scores)]);
  const readers = new InMemoryVistaReaders(registry);
  readers.journal.push(...laneShots(definition, 1, scores));
  const projector = new VistaSnapshotProjector(readers);
  const inputs = projector.readInputs(source);
  const participant = projector.projectParticipants(inputs).participants[0]!;
  return { ...inputs, participant };
}

describe('Vista ranking inputs', () => {
  it('keeps the score sequence but excludes sighting, unrecorded and missing observations from tie evidence', () => {
    const { source, observations, participant } = fourShots();
    participant.shots[0]!.mode = 'sighting';
    participant.shots[1]!.recorded = false;
    const available = observations.filter((shot) => shot.shotId !== shotId(1, 3));

    const read = createRankingInputReader(source, available, []);
    const input = read(participant);
    expect(input.shots).toEqual([10, 10.1, 10.2, 10.3]);
    expect(input.rankingShots?.map((shot) => shot.shotId)).toEqual([null, null, null, shotId(1, 4)]);
    expect(read(participant)).toBe(input);
  });

  it('uses the Lane label and empty evidence when a saved score is unavailable', () => {
    const { observations, participant } = fourShots();
    const read = createRankingInputReader({ lanes: [] }, observations, []);
    const series = [{ stage: 1, index: 0, total: null }];
    expect(read({ ...participant, name: null, total: null, series })).toEqual({
      totalScore: 0,
      familyName: participant.laneName,
      seriesScores: [0],
      shots: [],
      rankingShots: [],
    });
  });
});
