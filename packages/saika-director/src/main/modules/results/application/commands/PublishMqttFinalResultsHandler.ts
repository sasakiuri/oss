import { assertParticipantCount } from '@/main/domain/roundConfig';
import { EventId, ParticipantId } from '@/main/modules/championship';
import type { CompetitionTypeDefinition } from '@/shared/competitionTypes';
import { isEffectiveElimination, type IFinalControlRepository } from '@/main/modules/final-control';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import { FinalResult } from '../../domain/FinalResult';
import { FinalResultId } from '../../domain/FinalResultId';
import { finalPlacings, finalWinnerRefusal } from '../../domain/FinalPlacings';
import type { IFinalResultRepository } from '../../domain/IFinalResultRepository';
import {
  expectedScoreMode,
  flattenShots,
  laneSnapshotFor,
  laneSourceRefusal,
  matchesResultProjection,
  sumShots,
} from './laneScoreSnapshot';
import {
  relayAssignments,
  failure,
  type PublishMqttResultsCommand,
  type PublishResultsResponse,
} from './PublishMqttResults';

/** Publishes immutable MQTT score snapshots using the independent Final-control placing ledger. */
export class PublishMqttFinalResultsHandler {
  constructor(
    private readonly queryBus: QueryBus,
    private readonly repository: Pick<IFinalResultRepository, 'transaction' | 'deleteByEventId' | 'save'>,
    private readonly finalControl: Pick<IFinalControlRepository, 'findByCompetition'>,
  ) {}

  async execute(
    command: PublishMqttResultsCommand,
    definition: CompetitionTypeDefinition,
  ): Promise<PublishResultsResponse> {
    try {
      assertParticipantCount(definition, command.lanes.length);
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
    const assignments = await relayAssignments(this.queryBus, command, 'FINAL');
    if ('refusal' in assignments) return assignments.refusal;
    const assignmentByParticipant = assignments.byParticipant;

    const decisions = this.finalControl.findByCompetition(command.competitionId).filter(isEffectiveElimination);
    if (decisions.some((decision) => decision.participantCount !== command.lanes.length)) {
      return failure('Final checkpoint participant count does not match the starting field');
    }
    const laneDecision = finalPlacings(decisions, command.lanes.length, command, {
      definition,
      label: 'Final',
      placedSubjects: 'eliminated Lane',
      subjectOf: (decision) => decision.selectedLaneId,
    });
    if (typeof laneDecision === 'string') return failure(laneDecision);
    const winnerRefusal = finalWinnerRefusal(
      'Final',
      command.lanes.filter((lane) => !laneDecision.has(lane.laneId)).length,
    );
    if (winnerRefusal) return failure(winnerRefusal);
    const expectedAcc = expectedScoreMode(definition);
    const stage1Shots = definition.resultFormat.stage1Shots ?? 0;
    const prepared: FinalResult[] = [];
    const seenParticipants = new Set<string>();
    for (const lane of command.lanes) {
      const { athlete, score } = laneSnapshotFor(lane, command.competitionId);
      if (!athlete) return failure(`Lane ${lane.laneId} has no tournament athlete assigned`);
      if (!score) return failure(`Lane ${lane.laneId} has no final score snapshot`);
      const refusal = laneSourceRefusal(lane, score, athlete.id);
      if (refusal) return failure(refusal);
      if (score.acc !== expectedAcc) return failure(`Lane ${lane.laneId} scoring mode does not match ${definition.id}`);
      if (!matchesResultProjection(definition, score))
        return failure(`Lane ${lane.laneId} result projection does not match ${definition.id}`);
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
