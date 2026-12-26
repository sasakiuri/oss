// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@sasakiuri/saika-rules';

import type { MqttControlSnapshotDto, ParticipantDto } from '@/shared/ipc/contracts';
import { isStartingEntryStatus } from '@/shared/ipc/contracts/championship.contract';

import type { FiringPointAssignmentPlan } from './assignmentPlanning';
import {
  supportsLocalAssignment,
  type SupportedLaneCompetitionType,
} from '../shared/competition/supportedCompetitionTypes';

export interface LocalRelay {
  championshipId: string;
  eventId: string;
  competitionTypeId: SupportedLaneCompetitionType;
  plan: FiringPointAssignmentPlan;
  /** Only a previously interrupted setup can be resumed. */
  competitionId: string | null;
}

export function relayContext({ eventId, plan }: LocalRelay) {
  return { eventId, relayNumber: plan.relayNumber };
}

/** A partial plan is useful for manual operation but must never launch a different relay. */
export function reviewLocalRelay(relay: LocalRelay, participants: ParticipantDto[], snapshot: MqttControlSnapshotDto) {
  const { competitionId, competitionTypeId, plan } = relay;
  const issues: string[] = [];
  const competition = snapshot.competitions.find((item) => item.competitionId === competitionId);
  const members = new Set(competition?.laneIds);
  const pending = new Set(competition?.pendingJoinLaneIds);
  const points = new Set(plan.assignments.map(({ laneId }) => laneId));
  const entrants = new Set(plan.assignments.map(({ athlete }) => athlete.id));
  if (!snapshot.connected) issues.push('Connect to the broker first.');
  if (!supportsLocalAssignment(competitionTypeId)) issues.push('Use manual setup for this event type.');
  if (!plan.totalAssignments || plan.assignments.length !== plan.totalAssignments)
    issues.push('Resolve all missing or duplicate assignments before setup.');
  if (points.size !== plan.assignments.length || entrants.size !== plan.assignments.length)
    issues.push('Each Lane and athlete must appear only once in this relay.');
  if (!competitionId && snapshot.competitions.length > 0)
    issues.push('Finish the existing competition or use manual setup.');
  if (
    competitionId &&
    (!competition ||
      competition.competitionTypeId !== competitionTypeId ||
      competition.phase !== 'NOT_STARTED' ||
      competition.laneIds.some((id) => !points.has(id)))
  )
    issues.push('The selected competition no longer matches this relay. Review Lane membership.');

  const busy = new Set(
    snapshot.competitions.filter((item) => item.competitionId !== competitionId).flatMap((item) => item.laneIds),
  );
  const lanes = new Map(snapshot.lanes.map((lane) => [lane.laneId, lane]));
  const eligible = new Set(
    participants
      .filter((participant) => isStartingEntryStatus(participant.entryStatus ?? 'COMPETING'))
      .map(({ id }) => id),
  );
  const joinLaneIds: string[] = [];
  const assignments = plan.assignments.filter(({ laneId, athlete, firingPointNumber }) => {
    const lane = lanes.get(laneId);
    const point = 'Firing point ' + firingPointNumber;
    if (!eligible.has(athlete.id)) issues.push(point + ': athlete is not a starter.');
    if (busy.has(laneId)) issues.push(point + ': already in another competition.');
    if (lane?.hardware?.connection.status !== 'connected') issues.push(point + ': check the target connection.');
    if (lane?.safetyState?.status === 'STOPPED') issues.push(point + ': safety STOP active.');
    const needsJoin = !members.has(laneId) || pending.has(laneId);
    if (needsJoin) joinLaneIds.push(laneId);
    if (!lane?.assignment?.athlete) return true;
    if (
      lane.assignment.competitionId !== competitionId ||
      canonicalJson(lane.assignment.athlete) !== canonicalJson(athlete)
    )
      issues.push(point + ': review the existing athlete assignment.');
    return needsJoin;
  });
  return { issues, joinLaneIds, assignments };
}
