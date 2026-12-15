// SPDX-License-Identifier: MIT
import type {
  AdjudicateQualificationRecoveryExecutionPayload,
  AppendRangeInterruptionEntryPayload,
  ApplyLaneInterruptionCommandPayload,
  ApplyQualificationRecoverySettlementPayload,
  ApplyRangeInterruptionCommandPayload,
  CancelQualificationRecoveryExecutionPayload,
  CreateRangeInterruptionCasePayload,
  LinkCaseScopePayload,
  RangeInterruptionCaseDto,
  RecordQualificationTimedTargetRecoveryDecisionPayload,
  RecordTargetRecoveryAssessmentPayload,
  StartQualificationRecoveryExecutionPayload,
} from '@/shared/ipc/contracts';

export interface RangeInterruptionLaneOption {
  laneId: string;
  label: string;
  firingPointNumber: number | null;
  athleteName?: string;
  interruption?: {
    interruptionId: string;
    status: 'PAUSED' | 'RESUME_PENDING' | 'SIGHTING' | 'RUNNING_MATCH';
  };
  seriesSnapshot?: {
    stageIndex: number;
    seriesIndex: number;
    recordedShots: number;
    maxShots: number;
    seriesComplete: boolean;
    capturedAt: string;
  };
}

export type DetailAction =
  'pause' | 'end' | 'recovery' | 'grant' | 'qualification-decision' | 'resume' | 'match' | 'entry' | null;

/** A true result means the command succeeded in the current workspace visit. */
export interface RangeInterruptionCommands {
  create: (input: CreateRangeInterruptionCasePayload) => Promise<boolean>;
  appendEntry: (input: AppendRangeInterruptionEntryPayload) => Promise<boolean>;
  linkScope: (input: LinkCaseScopePayload) => Promise<boolean>;
  recordTargetRecovery: (input: RecordTargetRecoveryAssessmentPayload) => Promise<boolean>;
  recordQualificationDecision: (input: RecordQualificationTimedTargetRecoveryDecisionPayload) => Promise<boolean>;
  startQualificationRecovery: (input: StartQualificationRecoveryExecutionPayload) => Promise<boolean>;
  cancelQualificationRecovery: (input: CancelQualificationRecoveryExecutionPayload) => Promise<boolean>;
  adjudicateQualificationRecovery: (input: AdjudicateQualificationRecoveryExecutionPayload) => Promise<boolean>;
  applyQualificationSettlement: (input: ApplyQualificationRecoverySettlementPayload) => Promise<boolean>;
  /** Lane and range commands: main sends the operation and records the Lane outcome in the ledger. */
  applyLaneCommand: (input: ApplyLaneInterruptionCommandPayload) => Promise<boolean>;
  applyRangeCommand: (input: ApplyRangeInterruptionCommandPayload) => Promise<boolean>;
}

/** A form of one interruption record that submits one command and closes when it succeeded. */
export interface FormProps<K extends keyof RangeInterruptionCommands> {
  interruption: RangeInterruptionCaseDto;
  saving: boolean;
  onCancel: () => void;
  onSubmitCommand: RangeInterruptionCommands[K];
}
