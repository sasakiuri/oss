import type { FinalFiringRecordDto } from '@/shared/ipc/contracts';
import type { useFinalRecoveryCases } from './useFinalRecoveryCases';

export type FinalRecoveryCommands = Readonly<ReturnType<typeof useFinalRecoveryCases>['commands']>;

/** Commands of one case's isolated recovery firing. Each reloads the firing records, also after a failure. */
export interface FinalRecoveryFiringCommands {
  readonly start: (intent: FinalFiringRecordDto['intent']) => Promise<void>;
  readonly read: (id: string) => Promise<void>;
  readonly cancel: (id: string, reason: string) => Promise<void>;
}
