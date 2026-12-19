import type { useTargetExaminationCases } from './useTargetExaminationCases';

export interface TargetExaminationLaneOption {
  laneId: string;
  label: string;
  firingPointNumber: number | null;
  athleteName?: string;
}

/** A true result means the command succeeded in the current workspace visit. */
export type TargetExaminationCommands = Readonly<ReturnType<typeof useTargetExaminationCases>['commands']>;
