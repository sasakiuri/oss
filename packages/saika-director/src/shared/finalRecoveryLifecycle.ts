// SPDX-License-Identifier: Apache-2.0
import type { FinalRecoveryCaseDto, FinalRecoveryEntryTypeDto } from './ipc/contracts';
import { lifecycleEntryTypes, type Lifecycle } from './procedureLifecycle';

type Status = FinalRecoveryCaseDto['status'];

/** The Final recovery case lifecycle; main records by it and the renderer offers its entry types. */
export const FINAL_RECOVERY_LIFECYCLE: Lifecycle<FinalRecoveryEntryTypeDto, Status> = {
  STOP_RECORDED: { from: ['OPEN'], to: 'STOPPED', refusal: 'Only an open recovery case can record the stop' },
  JURY_RULING: {
    from: ['OPEN', 'STOPPED'],
    to: 'RULING_RECORDED',
    refusal: 'Record the Jury ruling before authorizing recovery',
  },
  REMEDY_AUTHORIZED: {
    from: ['RULING_RECORDED', 'RECOVERY_AUTHORIZED'],
    to: 'RECOVERY_AUTHORIZED',
    refusal: 'A Jury ruling is required before authorizing recovery',
  },
  RESUMED: {
    from: ['RECOVERY_AUTHORIZED'],
    to: 'RESUMED',
    refusal: 'Recovery must be authorized before recording resumption',
  },
  COMPLETED: {
    from: ['RECOVERY_AUTHORIZED', 'RESUMED'],
    to: 'COMPLETED',
    refusal: 'Recovery must be authorized before completing the case',
  },
  NOTE: { from: 'ANY', to: null },
  VOID: { from: 'ANY', to: 'VOID' },
};

/** The entries an official may record on a case in its status; none once it is void. */
export function finalRecoveryEntryTypes(status: Status): FinalRecoveryEntryTypeDto[] {
  return status === 'VOID' ? [] : lifecycleEntryTypes(FINAL_RECOVERY_LIFECYCLE, status);
}
