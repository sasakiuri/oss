import type {
  AppendFinalRecoveryEntryPayload,
  CreateFinalRecoveryCasePayload,
  FinalFiringRecordDto,
  FinalRecoveryCaseDto,
} from '@/shared/ipc/contracts';

/** Binds the athlete or team the malfunction allowance of a case counts against. */
export interface BindAllowanceSubjectPayload {
  readonly caseId: string;
  readonly subject: NonNullable<FinalRecoveryCaseDto['allowanceSubject']>;
  readonly officialName: string;
  readonly statement: string;
}

/**
 * Commands of the Final recovery workspace. One busy flag and one error cover the queries and every command. Each
 * resolves `true` when the command succeeded in the current workspace visit; a form then clears its draft.
 */
export interface FinalRecoveryCommands {
  readonly create: (payload: CreateFinalRecoveryCasePayload) => Promise<boolean>;
  readonly bindAllowanceSubject: (payload: BindAllowanceSubjectPayload) => Promise<boolean>;
  readonly appendEntry: (payload: AppendFinalRecoveryEntryPayload) => Promise<boolean>;
}

/** Commands of one case's isolated recovery firing. Each reloads the firing records, also after a failure. */
export interface FinalRecoveryFiringCommands {
  readonly start: (intent: FinalFiringRecordDto['intent']) => Promise<void>;
  readonly read: (id: string) => Promise<void>;
  readonly cancel: (id: string, reason: string) => Promise<void>;
}
