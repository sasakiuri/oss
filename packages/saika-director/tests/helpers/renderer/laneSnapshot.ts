// SPDX-License-Identifier: Apache-2.0
import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';

/** A discovered Lane with no hardware, assignment, competition or shots yet. */
export function directorLane({
  laneId,
  ...overrides
}: Pick<DirectorLaneSnapshotDto, 'laneId'> & Partial<DirectorLaneSnapshotDto>): DirectorLaneSnapshotDto {
  return {
    laneId,
    laneAlias: '',
    firingPointNumber: null,
    hardware: null,
    competitionState: null,
    assignment: null,
    score: null,
    lastRawShot: null,
    lastCompetitionShot: null,
    lastSeenAt: '2026-08-26T00:00:00.000Z',
    ...overrides,
  };
}
