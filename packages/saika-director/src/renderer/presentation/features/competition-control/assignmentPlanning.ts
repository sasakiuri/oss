// SPDX-License-Identifier: Apache-2.0
import type { DirectorLaneSnapshotDto, FiringPointAssignmentDto, ParticipantDto } from '@/shared/ipc/contracts';
import type { Athlete } from '@sasakiuri/saika-protocol/LaneAssignment';

export interface PlannedFiringPointAssignment {
  firingPointNumber: number;
  laneId: string;
  laneAlias: string;
  athlete: Athlete;
}

export interface FiringPointAssignmentPlan {
  relayNumber: number;
  totalAssignments: number;
  assignments: PlannedFiringPointAssignment[];
  missingLaneFiringPointNumbers: number[];
  ambiguousLaneFiringPointNumbers: number[];
  duplicateAssignmentFiringPointNumbers: number[];
  missingParticipantIds: string[];
}

export interface FiringPointAssignmentApplicationResult {
  succeeded: number;
  skipped: number;
  failedFiringPointNumbers: number[];
}

interface BuildFiringPointAssignmentPlanInput {
  relayNumber: number;
  assignments: FiringPointAssignmentDto[];
  participants: ParticipantDto[];
  lanes: DirectorLaneSnapshotDto[];
}

interface ApplyFiringPointAssignmentPlanInput {
  competitionId: string;
  plan: FiringPointAssignmentPlan;
  assignAthlete: (input: {
    competitionId: string;
    laneId: string;
    athlete: Athlete;
  }) => Promise<{ success: true; data: { success: boolean } } | { success: false }>;
}

function sortedUnique(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

/** Manual corrections and saved assignments must send identical athlete identities. */
export function participantAthlete(participant: ParticipantDto, startNumber: number): Athlete {
  return {
    id: participant.id,
    startNumber,
    name: participant.playerName,
    ...(participant.teamId ? { teamId: participant.teamId } : {}),
    ...(participant.teamName ? { teamName: participant.teamName } : {}),
    ...(participant.gender ? { gender: participant.gender } : {}),
    ...(participant.nationCode ? { nationCode: participant.nationCode } : {}),
    ...(participant.issfId ? { issfCode: participant.issfId } : {}),
  };
}

/** Keep only unique rows. A lookup returns null for duplicates and undefined for an unassigned point. */
function indexFiringPoints<T extends { firingPointNumber: number | null }>(rows: readonly T[]) {
  const points = new Map<number, T | null>();
  for (const row of rows) {
    const point = row.firingPointNumber;
    if (point !== null) points.set(point, points.has(point) ? null : row);
  }
  return points;
}

export function buildFiringPointAssignmentPlan({
  relayNumber,
  assignments,
  participants,
  lanes,
}: BuildFiringPointAssignmentPlanInput): FiringPointAssignmentPlan {
  const relayAssignments = assignments.filter((assignment) => assignment.relayNumber === relayNumber);
  const assignmentsByFiringPoint = indexFiringPoints(relayAssignments);
  const lanesByFiringPoint = indexFiringPoints(lanes);
  const participantsById = new Map(
    participants.map((participant, index) => [participant.id, { participant, position: index + 1 }]),
  );

  const plannedAssignments: PlannedFiringPointAssignment[] = [];
  const missingLaneFiringPointNumbers: number[] = [];
  const ambiguousLaneFiringPointNumbers: number[] = [];
  const duplicateAssignmentFiringPointNumbers: number[] = [];
  const missingParticipantIds: string[] = [];

  for (const [firingPointNumber, assignment] of assignmentsByFiringPoint) {
    if (assignment === null) {
      duplicateAssignmentFiringPointNumbers.push(firingPointNumber);
      continue;
    }

    const entry = participantsById.get(assignment.participantId);
    if (!entry) {
      missingParticipantIds.push(assignment.participantId);
      continue;
    }

    const lane = lanesByFiringPoint.get(firingPointNumber);
    if (lane === undefined) {
      missingLaneFiringPointNumbers.push(firingPointNumber);
      continue;
    }
    if (lane === null) {
      ambiguousLaneFiringPointNumbers.push(firingPointNumber);
      continue;
    }

    const { participant, position } = entry;
    const startNumber =
      Number.isInteger(participant.sortOrder) && participant.sortOrder >= 0 ? participant.sortOrder + 1 : position;
    plannedAssignments.push({
      firingPointNumber,
      laneId: lane.laneId,
      laneAlias: lane.laneAlias,
      athlete: participantAthlete(participant, startNumber),
    });
  }

  return {
    relayNumber,
    totalAssignments: relayAssignments.length,
    assignments: plannedAssignments.sort((a, b) => a.firingPointNumber - b.firingPointNumber),
    missingLaneFiringPointNumbers: sortedUnique(missingLaneFiringPointNumbers),
    ambiguousLaneFiringPointNumbers: sortedUnique(ambiguousLaneFiringPointNumbers),
    duplicateAssignmentFiringPointNumbers: sortedUnique(duplicateAssignmentFiringPointNumbers),
    missingParticipantIds: [...new Set(missingParticipantIds)],
  };
}

export async function applyFiringPointAssignmentPlan({
  competitionId,
  plan,
  assignAthlete,
}: ApplyFiringPointAssignmentPlanInput): Promise<FiringPointAssignmentApplicationResult> {
  const outcomes = await Promise.allSettled(
    plan.assignments.map((assignment) =>
      assignAthlete({
        competitionId,
        laneId: assignment.laneId,
        athlete: assignment.athlete,
      }),
    ),
  );
  const failedFiringPointNumbers: number[] = [];
  let succeeded = 0;
  outcomes.forEach((outcome, index) => {
    if (outcome.status === 'fulfilled' && outcome.value.success && outcome.value.data.success) {
      succeeded += 1;
      return;
    }
    const firingPointNumber = plan.assignments[index]?.firingPointNumber;
    if (firingPointNumber !== undefined) failedFiringPointNumbers.push(firingPointNumber);
  });

  return {
    succeeded,
    skipped: plan.totalAssignments - plan.assignments.length,
    failedFiringPointNumbers,
  };
}
