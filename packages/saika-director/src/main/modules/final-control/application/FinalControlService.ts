import { laneCommandRecordStatus, type LaneCommandRecordStatus } from '@/shared/laneCommandOutcome';
import { KeyedOperationQueue } from '@/main/shared-infra/operations/KeyedOperationQueue';
import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import type {
  AssessFinalCheckpointPayload,
  FinalCheckpointAssessmentDto,
  FinalControlDecisionDto,
  RecordFinalControlDecisionPayload,
  RetireFinalControlDecisionPayload,
  VoidFinalControlDecisionPayload,
} from '@/shared/ipc/contracts';
import { FinalCheckpointPolicy } from '../domain/FinalCheckpointPolicy';
import { isEffectiveElimination } from '../domain/FinalControlDecisionState';
import type { IFinalControlRepository } from '../domain/IFinalControlRepository';
import type { IFinalistRetirementTransport } from '../domain/IFinalistRetirementTransport';

/** The outcome of one retirement command for a Final checkpoint decision. */
export interface FinalControlCommandResultInput {
  readonly decisionId: string;
  readonly commandId: string;
  readonly status: LaneCommandRecordStatus;
  readonly statement: string;
  readonly officialName: string;
}

export class FinalControlService {
  /** Retirements of one decision run one at a time, so a repeated request reads the first outcome. */
  private readonly retirements = new KeyedOperationQueue();

  constructor(
    private readonly repository: IFinalControlRepository,
    private readonly competitionTypes: CompetitionTypeRegistry,
    private readonly transport: IFinalistRetirementTransport,
    private readonly policy = new FinalCheckpointPolicy(),
  ) {}

  list(competitionId: string): FinalControlDecisionDto[] {
    return this.repository.findByCompetition(competitionId);
  }

  assess(input: AssessFinalCheckpointPayload): FinalCheckpointAssessmentDto {
    return this.assessCurrent(
      input,
      this.list(input.competitionId).filter((decision) => !decision.voided),
    );
  }

  private assessCurrent(
    input: AssessFinalCheckpointPayload,
    current: readonly FinalControlDecisionDto[],
  ): FinalCheckpointAssessmentDto {
    const completed = current.filter(isEffectiveElimination);
    const assessment = this.policy.assess(this.competitionTypes.get(input.competitionTypeId), {
      participantCount: input.participantCount,
      lanes: input.lanes,
      completedRanks: new Set(completed.map((decision) => decision.rank)),
    });
    const refuse = (guidance: string): FinalCheckpointAssessmentDto => ({
      ...assessment,
      status: 'INCONSISTENT',
      candidateLaneIds: [],
      resolutionRequirement: null,
      guidance,
    });
    if (current.some((decision) => decision.participantCount !== input.participantCount)) {
      return refuse('Final participant count cannot change after control decisions have been recorded');
    }
    if (current.some((decision) => decision.competitionTypeId !== input.competitionTypeId)) {
      return refuse('Final competition type cannot change after control decisions have been recorded');
    }
    // A matching active count alone can hide a different Lane marked finished.
    const finished = new Set(input.lanes.filter((lane) => lane.finished).map((lane) => lane.laneId));
    const missing = completed.find((decision) => !finished.has(decision.selectedLaneId));
    if (missing) return refuse(`Rank ${missing.rank} requires retired Lane ${missing.selectedLaneId} to be finished`);
    return assessment;
  }

  recordDecision(input: RecordFinalControlDecisionPayload): FinalControlDecisionDto {
    const current = this.list(input.competitionId).filter((decision) => !decision.voided);
    if (input.eventId && current.some((decision) => decision.eventId && decision.eventId !== input.eventId)) {
      throw new Error('Final checkpoint history is linked to another event');
    }
    const assessment = this.assessCurrent(input, current);
    if (assessment.status !== 'READY' && assessment.status !== 'TIE') {
      throw new Error(assessment.guidance);
    }
    if (assessment.afterShot === null || assessment.expectedRank === null) {
      throw new Error('The Final checkpoint has no elimination decision');
    }
    const existingRank = current.find((decision) => decision.rank === assessment.expectedRank);
    if (existingRank) throw new Error(`Rank ${assessment.expectedRank} already has a current decision`);
    if (!assessment.candidateLaneIds.includes(input.selectedLaneId)) {
      throw new Error('The selected Lane is not among the lowest-score checkpoint candidates');
    }
    const resolutionStatement = input.resolutionStatement?.trim() || null;
    if (assessment.status === 'READY' && input.resolution !== assessment.resolutionRequirement) {
      throw new Error(`This checkpoint requires ${assessment.resolutionRequirement}`);
    }
    if (assessment.status === 'TIE') {
      if (input.resolution !== 'SHOOT_OFF' && input.resolution !== 'JURY_DECISION')
        throw new Error('A tied checkpoint requires a shoot-off or Jury decision');
      if (!resolutionStatement) throw new Error('A tied checkpoint requires a resolution statement');
    }
    const decision = {
      id: input.id ?? crypto.randomUUID(),
      competitionId: input.competitionId,
      eventId: input.eventId ?? null,
      competitionTypeId: input.competitionTypeId,
      participantCount: input.participantCount,
      afterShot: assessment.afterShot,
      rank: assessment.expectedRank,
      selectedLaneId: input.selectedLaneId,
      scoreSnapshot: input.lanes,
      tiedLaneIds: assessment.status === 'TIE' ? assessment.candidateLaneIds : [],
      resolution: input.resolution,
      resolutionStatement,
      officialName: input.officialName.trim(),
      ruleReference: assessment.ruleReference,
      recordedAt: input.recordedAt ?? new Date().toISOString(),
    } satisfies Omit<FinalControlDecisionDto, 'voided' | 'commandCompleted' | 'commandAttempts'>;
    this.repository.appendDecision(decision);
    return this.requireDecision(decision.id);
  }

  /**
   * Stops the decided Lane at the decided rank and shot, then records the Lane's answer as a command result. A
   * decision whose Lane already acknowledged is returned unchanged; a voided decision commands nothing.
   */
  retire(input: RetireFinalControlDecisionPayload): Promise<FinalControlDecisionDto> {
    return this.retirements.run([input.decisionId], () => this.retireNow(input));
  }

  private async retireNow(input: RetireFinalControlDecisionPayload): Promise<FinalControlDecisionDto> {
    const decision = this.requireDecision(input.decisionId);
    if (decision.voided) throw new Error('Cannot append a command result to a voided Final decision');
    if (decision.commandCompleted) return decision;
    const command = await this.transport.retire({
      competitionId: decision.competitionId,
      laneId: decision.selectedLaneId,
      checkpointId: decision.id,
      rank: decision.rank,
      afterShot: decision.afterShot,
    });
    const laneResult = command.lanes.find((lane) => lane.laneId === decision.selectedLaneId);
    const status = laneCommandRecordStatus(laneResult?.status);
    return this.recordCommandResult({
      decisionId: decision.id,
      commandId: command.commandId,
      status,
      statement:
        laneResult?.error?.message ??
        (status === 'DONE'
          ? `Lane retired as rank ${decision.rank} after shot ${decision.afterShot}`
          : `Lane command ended with ${status.toLowerCase()}`),
      officialName: input.officialName,
    });
  }

  recordCommandResult(input: FinalControlCommandResultInput): FinalControlDecisionDto {
    const decision = this.requireDecision(input.decisionId);
    const duplicate = decision.commandAttempts.find((attempt) => attempt.commandId === input.commandId);
    if (duplicate) {
      if (duplicate.status !== input.status)
        throw new Error('The command result was already recorded with another status');
      return decision;
    }
    if (decision.voided) throw new Error('Cannot append a command result to a voided Final decision');
    this.repository.appendEntry({
      id: crypto.randomUUID(),
      decisionId: decision.id,
      entryType: 'COMMAND_RESULT',
      commandId: input.commandId,
      commandStatus: input.status,
      statement: input.statement.trim(),
      officialName: input.officialName.trim(),
      recordedAt: new Date().toISOString(),
    });
    return this.requireDecision(decision.id);
  }

  voidDecision(input: VoidFinalControlDecisionPayload): FinalControlDecisionDto {
    if (this.retirements.hasPending(input.decisionId)) throw new Error('Final retirement is in progress');
    const decision = this.requireDecision(input.decisionId);
    if (decision.voided) return decision;
    if (decision.commandCompleted) {
      throw new Error('A decision whose Lane command completed cannot be voided; record a Jury correction separately');
    }
    this.repository.appendEntry({
      id: input.id ?? crypto.randomUUID(),
      decisionId: decision.id,
      entryType: 'VOID',
      commandId: null,
      commandStatus: null,
      statement: input.reason.trim(),
      officialName: input.officialName.trim(),
      recordedAt: input.recordedAt ?? new Date().toISOString(),
    });
    return this.requireDecision(decision.id);
  }

  private requireDecision(id: string): FinalControlDecisionDto {
    const decision = this.repository.findById(id);
    if (!decision) throw new Error(`Final control decision not found: ${id}`);
    return decision;
  }
}
