// SPDX-License-Identifier: Apache-2.0
import type { RangeCommandScope } from '@/shared/rangeInterruptionCommands';
import type { RangeInterruptionCaseDto } from '@/shared/ipc/contracts';
import type { useRangeInterruptionCases } from './useRangeInterruptionCases';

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
  RangeCommandScope['operation'] | 'end' | 'recovery' | 'grant' | 'qualification-decision' | 'entry' | null;

/** A true result means the command succeeded in the current workspace visit. */
export type RangeInterruptionCommands = Readonly<ReturnType<typeof useRangeInterruptionCases>['commands']>;

/** A form of one interruption record that submits one command and closes when it succeeded. */
export interface FormProps<K extends keyof RangeInterruptionCommands> {
  interruption: RangeInterruptionCaseDto;
  saving: boolean;
  onCancel: () => void;
  onSubmitCommand: RangeInterruptionCommands[K];
}
