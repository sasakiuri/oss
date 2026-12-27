// SPDX-License-Identifier: Apache-2.0
/** Adapt validated MQTT requests to recovery controls. The subscriber owns publication and acknowledgements. */
import type { z } from 'zod';

import type { laneCommandSchemas } from '@/main/modules/mqtt/domain/MqttCommandSchemas';
import type {
  IQualificationRecoveryAdjudicationControl,
  IQualificationRecoveryControl,
  IQualificationRecoverySettlementControl,
} from '@/main/modules/qualification-recovery';

export function startRecoveryFiring(
  control: Pick<IQualificationRecoveryControl, 'start'>,
  competitionId: string,
  command: z.output<typeof laneCommandSchemas.StartQualificationRecoveryCommandSchema>,
  assertFiringAllowed: () => void,
) {
  return control.start(
    {
      runId: command.runId,
      decisionId: command.decisionId,
      interruptionId: command.interruptionId,
      competitionId,
      stageIndex: command.stageIndex,
      seriesIndex: command.seriesIndex,
      expectedMatchProgramId: command.expectedMatchProgramId,
      expectedSeriesShotLimit: command.expectedSeriesShotLimit,
      expectedRecordedShots: command.expectedRecordedShots,
      authorization: command.authorization,
      loadAt: new Date(command.loadAt),
      officialName: command.officialName,
      decisionRuleReference: command.decisionRuleReference,
      decidedAt: new Date(command.decidedAt),
    },
    assertFiringAllowed,
  );
}

/** Cancellation needs an existing run. Adjudication and settlement can create their first record. */
export function cancelRecoveryFiring(
  control: Pick<IQualificationRecoveryControl, 'get' | 'cancel'>,
  competitionId: string,
  command: z.output<typeof laneCommandSchemas.CancelQualificationRecoveryCommandSchema>,
) {
  const current = control.get(command.runId);
  if (!current || current.competitionId !== competitionId) {
    throw new Error(`Qualification recovery run ${command.runId} does not belong to this competition`);
  }
  return control.cancel({ runId: current.runId, reason: command.reason });
}

export function applyRecoveryEvidence(
  control: Pick<IQualificationRecoveryAdjudicationControl, 'get' | 'apply'>,
  competitionId: string,
  command: z.output<typeof laneCommandSchemas.ApplyQualificationRecoveryCommandSchema>,
) {
  const current = control.get(command.runId);
  if (current && current.competitionId !== competitionId) {
    throw new Error(`Qualification recovery run ${command.runId} does not belong to this competition`);
  }
  return control.apply({
    runId: command.runId,
    competitionId,
    appliedBy: command.appliedBy,
    statement: command.statement,
    appliedAt: new Date(command.appliedAt),
  });
}

export function settleRecoveryDecision(
  control: Pick<IQualificationRecoverySettlementControl, 'get' | 'apply'>,
  competitionId: string,
  command: z.output<typeof laneCommandSchemas.SettleQualificationRecoveryCommandSchema>,
) {
  const current = control.get(command.decisionId);
  if (current && current.competitionId !== competitionId) {
    throw new Error(`Qualification recovery decision ${command.decisionId} does not belong to this competition`);
  }
  return control.apply({
    decisionId: command.decisionId,
    competitionId,
    interruptionId: command.interruptionId,
    treatment: command.treatment,
    stageIndex: command.stageIndex,
    seriesIndex: command.seriesIndex,
    expectedMatchProgramId: command.expectedMatchProgramId,
    expectedSeriesShotLimit: command.expectedSeriesShotLimit,
    expectedRecordedShots: command.expectedRecordedShots,
    decisionOfficialName: command.decisionOfficialName,
    decisionRuleReference: command.decisionRuleReference,
    decidedAt: new Date(command.decidedAt),
    appliedBy: command.appliedBy,
    statement: command.statement,
    appliedAt: new Date(command.appliedAt),
  });
}
