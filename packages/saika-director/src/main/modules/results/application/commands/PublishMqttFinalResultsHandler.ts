import {
  EventId,
  GetFiringPointAssignmentsByRelayToken,
  ParticipantId,
  type IEventDefinitionReader,
} from '@/main/modules/championship';
import { isEffectiveElimination, type IFinalControlRepository } from '@/main/modules/final-control';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import { resultKindOf } from '@/shared/competitionTypes';
import { FinalResult } from '../../domain/FinalResult';
import { FinalResultId } from '../../domain/FinalResultId';
import type { IFinalResultRepository } from '../../domain/IFinalResultRepository';
import { expectedScoreMode, flattenShots, sumShots } from './laneScoreSnapshot';
import { failure, type PublishMqttResultsCommand, type PublishResultsResponse } from './PublishMqttResults';

/** Publishes immutable MQTT score snapshots using the independent Final-control placing ledger. */
export class PublishMqttFinalResultsHandler {
  constructor(
    private readonly queryBus: QueryBus,
    private readonly events: Pick<IEventDefinitionReader, 'find'>,
    private readonly repository: IFinalResultRepository,
    private readonly finalControl: IFinalControlRepository,
  ) {}

  async execute(command: PublishMqttResultsCommand): Promise<PublishResultsResponse> {
    const definition = this.events.find(command.eventId);
    if (!definition) return failure(`Event ${command.eventId} not found`);
    if (definition.id !== command.competitionTypeId) {
      return failure(`Event uses ${definition.id}, but competition uses ${command.competitionTypeId}`);
    }
    if (resultKindOf(definition).scope !== 'FINAL') return failure(`${definition.id} is not a Final`);
    const assignments = await this.queryBus.execute(GetFiringPointAssignmentsByRelayToken, {
      eventId: command.eventId,
      relayNumber: command.relayNumber,
    });
    const assignmentByParticipant = new Map(assignments.map((assignment) => [assignment.participantId, assignment]));
    if (assignments.length !== command.lanes.length) {
      return failure(
        `Final relay has ${assignments.length} firing-point assignments, but ${command.lanes.length} Lane snapshots were supplied`,
      );
    }

    const decisions = this.finalControl.findByCompetition(command.competitionId).filter(isEffectiveElimination);
    const participantCount = command.lanes.length;
    const rankDecision = new Map(decisions.map((decision) => [decision.rank, decision]));
    for (let rank = participantCount; rank >= 2; rank -= 1) {
      const decision = rankDecision.get(rank);
      if (!decision) return failure(`Final rank ${rank} has no completed checkpoint command`);
      if (decision.eventId && decision.eventId !== command.eventId) {
        return failure(`Final rank ${rank} checkpoint is linked to another event`);
      }
    }
    const laneDecision = new Map(decisions.map((decision) => [decision.selectedLaneId, decision]));
    if (laneDecision.size !== participantCount - 1) {
      return failure('Final checkpoint history does not identify each eliminated Lane exactly once');
    }

    const remaining = command.lanes.filter((lane) => !laneDecision.has(lane.laneId));
    if (remaining.length !== 1) return failure(`Final history must leave one winner; found ${remaining.length}`);
    const expectedAcc = expectedScoreMode(definition);
    const stage1Shots = definition.resultFormat.stage1Shots ?? 0;
    const prepared: FinalResult[] = [];
    const seenParticipants = new Set<string>();
    for (const lane of command.lanes) {
      const athlete = lane.assignment?.competitionId === command.competitionId ? lane.assignment.athlete : null;
      const score = lane.score?.competitionId === command.competitionId ? lane.score : null;
      if (!athlete) return failure(`Lane ${lane.laneId} has no tournament athlete assigned`);
      if (!score) return failure(`Lane ${lane.laneId} has no final score snapshot`);
      if (score.acc !== expectedAcc) return failure(`Lane ${lane.laneId} scoring mode does not match ${definition.id}`);
      if (seenParticipants.has(athlete.id)) return failure(`Participant ${athlete.id} is assigned more than once`);
      seenParticipants.add(athlete.id);
      const assignment = assignmentByParticipant.get(athlete.id);
      if (!assignment) return failure(`Participant ${athlete.id} is not in the linked Final firing-point plan`);
      const placing = laneDecision.get(lane.laneId);
      const rank = placing?.rank ?? 1;
      const expectedShots = placing?.afterShot ?? definition.resultFormat.totalShots;
      if (score.totalShotCount !== expectedShots) {
        return failure(`Lane ${lane.laneId} has ${score.totalShotCount} shots; rank ${rank} requires ${expectedShots}`);
      }
      const shots = flattenShots(score);
      if (shots.length !== score.totalShotCount) return failure(`Lane ${lane.laneId} score snapshot is incomplete`);
      const stage1 = shots.slice(0, stage1Shots);
      const stage2 = shots.slice(stage1Shots);
      prepared.push(
        FinalResult.reconstruct({
          id: FinalResultId.generate(),
          eventId: EventId.create(command.eventId),
          participantId: ParticipantId.create(athlete.id),
          playerName: assignment.playerName,
          affiliation: assignment.affiliation,
          firingPointNumber: assignment.firingPointNumber,
          stage1Shots: stage1,
          stage1Total: sumShots(stage1),
          stage2Shots: stage2,
          stage2Total: sumShots(stage2),
          totalScore: score.totalScoreX10 / 10,
          finalRank: rank,
          eliminatedAtShot: placing?.afterShot,
          shootoffId: placing?.resolution === 'SHOOT_OFF' ? placing.id : undefined,
          remarks: placing?.resolutionStatement ?? '',
          status: placing ? 'eliminated' : 'finished',
        }),
      );
    }

    this.repository.transaction(() => {
      this.repository.deleteByEventId(command.eventId);
      prepared.forEach((result) => this.repository.save(result, command.competitionId));
    });
    return { savedCount: prepared.length, errors: [] };
  }
}
