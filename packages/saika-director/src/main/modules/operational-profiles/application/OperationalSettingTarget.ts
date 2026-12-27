// SPDX-License-Identifier: Apache-2.0
import type { OperationalMode } from '@/shared/ipc/contracts/operationalSettings.schema';

export interface OperationalSettingTarget {
  readonly id: string;
  readonly label: string;
  readonly scope: 'COMPETITION' | 'DIRECTOR';
  readonly supportedModes?: readonly OperationalMode[];
  read(
    competitionId: string,
  ): { mode: OperationalMode; context: string } | Promise<{ mode: OperationalMode; context: string }>;
  write(competitionId: string, mode: OperationalMode): void | Promise<void>;
}
