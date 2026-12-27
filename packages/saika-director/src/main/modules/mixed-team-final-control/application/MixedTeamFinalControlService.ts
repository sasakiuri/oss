import { laneCommandRecordStatus } from '@/shared/laneCommandOutcome';
import { isEffectiveElimination, type IFinalistRetirementTransport } from '@/main/modules/final-control';
import { KeyedOperationQueue } from '@/main/shared-infra/operations/KeyedOperationQueue';
import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import type {
  AssessMixedTeamFinalPayload,
  MixedTeamFinalAssessmentDto,
  MixedTeamFinalDecisionDto,
  RecordMixedTeamFinalDecisionPayload,
  RetireMixedTeamFinalDecisionPayload,
} from '@/shared/ipc/contracts';
import type { IMixedTeamFinalControlRepository } from '../domain/IMixedTeamFinalControlRepository';
import { MixedTeamFinalCheckpointPolicy } from '../domain/MixedTeamFinalCheckpointPolicy';

type MemberLaneResult = MixedTeamFinalDecisionDto['commandAttempts'][number]['laneResults'][number];

/** The outcomes of one retirement attempt for the member Lanes of a Mixed Team decision. */
export interface MixedTeamFinalCommandBatchInput {
  readonly decisionId: string;
  readonly laneResults: readonly MemberLaneResult[];
  readonly statement: string;
  readonly officialName: string;
}

export class MixedTeamFinalControlService {
  /** Retirements of one decision run one at a time, so a repeated request reads the first outcome. */
  private readonly retirements = new KeyedOperationQueue();

  constructor(
    private readonly repository: IMixedTeamFinalControlRepository,
    private readonly competitionTypes: CompetitionTypeRegistry,
    private readonly transport: IFinalistRetirementTransport,
    private readonly policy = new MixedTeamFinalCheckpointPolicy(),
  ) {}
  list(competitionId: string): MixedTeamFinalDecisionDto[] {
    return this.repository.findByCompetition(competitionId);
  }
  assess(input: AssessMixedTeamFinalPayload): MixedTeamFinalAssessmentDto {
    return this.assessCurrent(
      input,
      this.list(input.competitionId).filter((decision) => !decision.voided),
    );
  }

  private assessCurrent(
    input: AssessMixedTeamFinalPayload,
    current: readonly MixedTeamFinalDecisionDto[],
  ): MixedTeamFinalAssessmentDto {
    const completed = current.filter(isEffectiveElimination);
    const assessment = this.policy.assess(this.competitionTypes.get(input.competitionTypeId), {
      teams: input.teams,
      completedRanks: new Set(completed.map((decision) => decision.rank)),
    });
    const refuse = (guidance: string): MixedTeamFinalAssessmentDto => ({
      ...assessment,
      status: 'INCONSISTENT',
      candidateTeamIds: [],
      guidance,
    });
    if (current.some((decision) => decision.competitionTypeId !== input.competitionTypeId)) {
      return refuse('Mixed Team Final competition type cannot change after control decisions have been recorded');
    }
    if (assessment.status === 'INCONSISTENT') return assessment;
    // The number of active teams alone cannot identify the pair that acknowledged retirement.
    for (const decision of completed) {
      const retired = input.teams.find((team) => team.teamId === decision.selectedTeamId);
      const prior = decision.scoreSnapshot.find((team) => team.teamId === decision.selectedTeamId);
      if (
        !retired?.members.every(
          ({ laneId, participantId, finished }) =>
            finished &&
            decision.memberLaneIds.includes(laneId) &&
            prior?.members.some((member) => member.laneId === laneId && member.participantId === participantId),
        )
      ) {
        return refuse(
          `Rank ${decision.rank} requires both original members of retired team ${decision.selectedTeamId} to be finished`,
        );
      }
    }
    return assessment;
  }
  recordDecision(input: RecordMixedTeamFinalDecisionPayload): MixedTeamFinalDecisionDto {
    const current = this.list(input.competitionId).filter((decision) => !decision.voided);
    if (input.eventId && current.some((decision) => decision.eventId && decision.eventId !== input.eventId)) {
      throw new Error('Mixed Team Final checkpoint history is linked to another event');
    }
    const assessment = this.assessCurrent(input, current);
    if (assessment.status !== 'READY' && assessment.status !== 'TIE') throw new Error(assessment.guidance);
    if (assessment.afterShot === null || assessment.expectedRank === null)
      throw new Error('No team elimination is due');
    if (current.some((decision) => decision.rank === assessment.expectedRank)) {
      throw new Error(`Rank ${assessment.expectedRank} already has a current Mixed Team decision`);
    }
    if (!assessment.candidateTeamIds.includes(input.selectedTeamId)) {
      throw new Error('The selected team is not among the lowest-score candidates');
    }
    const selectedTeam = input.teams.find((team) => team.teamId === input.selectedTeamId)!;
    const memberLaneIds = selectedTeam.members.map((member) => member.laneId);
    if (memberLaneIds.length !== 2) throw new Error('The selected Mixed Team must have two Lane members');
    const resolutionStatement = input.resolutionStatement?.trim() || null;
    if (assessment.status === 'READY' && input.resolution !== 'CLEAR_LOWEST') {
      throw new Error('A clear lowest team must use CLEAR_LOWEST');
    }
    if (assessment.status === 'TIE') {
      if (input.resolution === 'CLEAR_LOWEST')
        throw new Error('A tied team checkpoint requires a shoot-off or Jury decision');
      if (!resolutionStatement) throw new Error('A tied team checkpoint requires a resolution statement');
    }
    const decision = {
      id: input.id ?? crypto.randomUUID(),
      competitionId: input.competitionId,
      eventId: input.eventId ?? null,
      competitionTypeId: input.competitionTypeId,
      afterShot: assessment.afterShot,
      rank: assessment.expectedRank,
      selectedTeamId: selectedTeam.teamId,
      memberLaneIds: memberLaneIds as [string, string],
      scoreSnapshot: input.teams,
      tiedTeamIds: assessment.status === 'TIE' ? assessment.candidateTeamIds : [],
      resolution: input.resolution,
      resolutionStatement,
      officialName: input.officialName.trim(),
      ruleReference: 'ISSF 6.18.3, 6.18.3.6',
      recordedAt: input.recordedAt ?? new Date().toISOString(),
    } satisfies Omit<
      MixedTeamFinalDecisionDto,
      'voided' | 'commandCompleted' | 'latestLaneStatuses' | 'commandAttempts'
    >;
    this.repository.appendDecision(decision);
    return this.requireDecision(decision.id);
  }
  /**
   * Stops every member Lane that has not acknowledged the retirement yet and records their answers as one attempt.
   * Throws after recording when a member Lane still needs a retry. A voided decision commands nothing.
   */
  retire(input: RetireMixedTeamFinalDecisionPayload): Promise<MixedTeamFinalDecisionDto> {
    return this.retirements.run([input.decisionId], () => this.retireNow(input));
  }

  private async retireNow(input: RetireMixedTeamFinalDecisionPayload): Promise<MixedTeamFinalDecisionDto> {
    const decision = this.requireDecision(input.decisionId);
    if (decision.voided) throw new Error('Cannot append Lane results to a voided team decision');
    const incompleteLaneIds = decision.memberLaneIds.filter((laneId) => decision.latestLaneStatuses[laneId] !== 'DONE');
    const commands = await Promise.allSettled(
      incompleteLaneIds.map((laneId) =>
        this.transport.retire({
          competitionId: decision.competitionId,
          laneId,
          checkpointId: decision.id,
          rank: decision.rank,
          afterShot: decision.afterShot,
        }),
      ),
    );
    const laneResults = commands.flatMap((command, index): MemberLaneResult[] => {
      if (command.status === 'rejected') return [];
      const laneId = incompleteLaneIds[index]!;
      const result = command.value.lanes.find((lane) => lane.laneId === laneId);
      return [
        {
          laneId,
          commandId: command.value.commandId,
          status: laneCommandRecordStatus(result?.status),
          error: result?.error?.message ?? null,
        },
      ];
    });
    if (laneResults.length > 0) {
      this.recordCommandBatch({
        decisionId: decision.id,
        laneResults,
        statement: `Retirement command for ${decision.selectedTeamId}: ${laneResults.map((result) => `${result.laneId.slice(0, 8)}=${result.status}`).join(', ')}`,
        officialName: input.officialName,
      });
    }
    if (
      commands.some((command) => command.status === 'rejected') ||
      laneResults.some((result) => result.status !== 'DONE')
    ) {
      throw new Error('Mixed Team retirement was only partially completed; retry the pending member Lane(s)');
    }
    return this.requireDecision(decision.id);
  }

  recordCommandBatch(input: MixedTeamFinalCommandBatchInput): MixedTeamFinalDecisionDto {
    const decision = this.requireDecision(input.decisionId);
    if (decision.voided) throw new Error('Cannot append Lane results to a voided team decision');
    const ids = input.laneResults.map((result) => result.laneId);
    if (new Set(ids).size !== ids.length || ids.some((laneId) => !decision.memberLaneIds.includes(laneId))) {
      throw new Error('Command results must identify unique members of the selected team');
    }
    const duplicateCommand = input.laneResults.find((result) =>
      decision.commandAttempts.some((attempt) =>
        attempt.laneResults.some((prior) => prior.commandId === result.commandId),
      ),
    );
    if (duplicateCommand) throw new Error(`Command ${duplicateCommand.commandId} is already recorded`);
    this.repository.appendEntry({
      id: crypto.randomUUID(),
      decisionId: decision.id,
      entryType: 'COMMAND_BATCH',
      commandResults: [...input.laneResults],
      statement: input.statement.trim(),
      officialName: input.officialName.trim(),
      recordedAt: new Date().toISOString(),
    });
    return this.requireDecision(decision.id);
  }
  private requireDecision(id: string): MixedTeamFinalDecisionDto {
    const decision = this.repository.findById(id);
    if (!decision) throw new Error(`Mixed Team Final decision not found: ${id}`);
    return decision;
  }
}
