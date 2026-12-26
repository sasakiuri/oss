// SPDX-License-Identifier: Apache-2.0
import type { QualificationRecoveryPosition as RecoveryPosition } from '@/main/domain/qualificationRecoveryPosition';
import type {
  CompetitionStartPhase,
  CompetitionTypeDefinition,
  CompetitionTypeRegistry,
} from '@/shared/competitionTypes';
import type { CompetitionStatePayload } from '@sasakiuri/saika-protocol/CompetitionState';

import { roundTypeOf } from './CompetitionStateRegistry';
import { assertPhaseStartReady } from './PhaseStartGuard';

export interface TimedTargetPosition {
  readonly programId: string;
  readonly purpose: 'SIGHTING' | 'MATCH';
  readonly stageIndex: number;
  readonly seriesIndex: number;
}

type QualificationRecoveryPosition = Omit<RecoveryPosition, 'expectedRecordedShots'> & {
  readonly competitionId: string;
};
/**
 * Checks a control against the definition its MQTT competition runs before a workflow sends anything.
 * The IPC handlers, the Final script port and the command-bus registrations use these checks; the
 * workflows check the retained competition and Lane states.
 */
export class CompetitionDefinitionPreconditions {
  constructor(
    private readonly competitionTypeRegistry: Pick<CompetitionTypeRegistry, 'get'>,
    private readonly getCompetition: (competitionId: string) => CompetitionStatePayload | undefined,
  ) {}

  requireCompetition(competitionId: string): CompetitionStatePayload {
    const competition = this.getCompetition(competitionId);
    if (!competition) throw new Error(`Competition not found: ${competitionId}`);
    return competition;
  }

  definitionOf(competition: Pick<CompetitionStatePayload, 'competitionTypeId'>): CompetitionTypeDefinition {
    return this.competitionTypeRegistry.get(competition.competitionTypeId);
  }

  /** Every readiness requirement of the definition for starting the phase must be acknowledged. */
  assertPhaseStartAcknowledged(
    definition: CompetitionTypeDefinition,
    phase: CompetitionStartPhase,
    acknowledgedRequirementIds: readonly string[] | undefined,
  ): void {
    assertPhaseStartReady(definition, phase, acknowledgedRequirementIds);
  }

  /** A conventional MATCH needs a generic timer; a timed-target competition must not use one. */
  assertMatchTimer(definition: CompetitionTypeDefinition, durationSeconds: number | undefined): void {
    if (definition.timedTarget && durationSeconds !== undefined) {
      throw new Error(`Timed-target competition ${definition.id} must not use a generic MATCH timer`);
    }
    if (!definition.timedTarget && durationSeconds === undefined) {
      throw new Error(`Competition type ${definition.id} requires a generic MATCH timer duration`);
    }
  }

  /** The program must be the one the definition binds to that stage and series for the purpose. */
  assertTimedTargetProgram(definition: CompetitionTypeDefinition, position: TimedTargetPosition): void {
    if (!definition.timedTarget) throw new Error(`Competition type ${definition.id} has no timed target program`);
    const stage = definition.config.stages[position.stageIndex];
    const series = stage?.series[position.seriesIndex];
    if (!stage || !series || stage.type !== 'match') {
      throw new Error(`Timed target position ${position.stageIndex}:${position.seriesIndex} is not configured`);
    }
    const expectedProgramId =
      position.purpose === 'SIGHTING' ? stage.sightingTimedTargetProgramId : series.timedTargetProgramId;
    if (expectedProgramId !== position.programId) {
      throw new Error(
        `Timed target program ${position.programId} does not match ${position.purpose} at ${position.stageIndex}:${position.seriesIndex}`,
      );
    }
    const program = definition.timedTarget.programs.find((candidate) => candidate.id === position.programId);
    if (!program || program.purpose !== position.purpose) {
      throw new Error(`Timed target program ${position.programId} is not available for ${position.purpose}`);
    }
  }

  /** A Qualification recovery must name a timed MATCH series of a definition with Qualification recovery. */
  assertQualificationRecoveryPosition(position: QualificationRecoveryPosition): void {
    const competition = this.requireCompetition(position.competitionId);
    const definition = this.definitionOf(competition);
    if (roundTypeOf(competition) !== 'Qualification' || definition.config.name !== 'Qualification') {
      throw new Error('Qualification recovery requires a Qualification competition');
    }
    if (definition.timedTarget?.recovery.procedure !== 'QUALIFICATION') {
      throw new Error(`Competition type ${definition.id} has no Qualification recovery capability`);
    }
    const stage = definition.config.stages[position.stageIndex];
    const series = stage?.series[position.seriesIndex];
    if (!stage || !series || stage.type !== 'match') {
      throw new Error(
        `Qualification recovery position ${position.stageIndex}:${position.seriesIndex} is not configured`,
      );
    }
    if (series.timedTargetProgramId !== position.expectedMatchProgramId) {
      throw new Error(
        `Recovery program ${position.expectedMatchProgramId} does not match ${position.stageIndex}:${position.seriesIndex}`,
      );
    }
    if (series.shots !== position.expectedSeriesShotLimit) {
      throw new Error(
        `Recovery shot limit ${position.expectedSeriesShotLimit} does not match ${position.stageIndex}:${position.seriesIndex}`,
      );
    }
  }
}
