import type {
  AppendQualificationMalfunctionEntryPayload,
  QualificationMalfunctionCaseDto,
} from '@/shared/ipc/contracts';
import { qualificationMalfunctionEntryTypes } from '@/shared/qualificationMalfunctionLifecycle';
import { qualificationMalfunctionRemedy } from '@/shared/qualificationMalfunctionRemedy';

export type MalfunctionEntryType = AppendQualificationMalfunctionEntryPayload['type'];

/** The remedy the event rules require for a case, with the number of shots to fire. */
export interface RequiredRemedy {
  readonly remedy: NonNullable<AppendQualificationMalfunctionEntryPayload['remedy']>;
  readonly shotsToFire: number;
}

/** The entry types an official may append to a case in its current status and policy; none once it is void. */
export function availableEntryTypes(value: QualificationMalfunctionCaseDto): MalfunctionEntryType[] {
  return qualificationMalfunctionEntryTypes(value.status, {
    allowable: latestClassification(value) === 'ALLOWABLE',
    juryMayExtendRepair: value.policySnapshot.repair.juryMayExtend,
  });
}

/** The remedy the event rules require for a case (see `qualificationMalfunctionRemedy`); `null` while they cannot decide. */
export function requiredRemedy(value: QualificationMalfunctionCaseDto): RequiredRemedy | null {
  const decision = qualificationMalfunctionRemedy(value, latestClassification(value));
  return 'missing' in decision ? null : decision;
}

function latestClassification(value: QualificationMalfunctionCaseDto): 'ALLOWABLE' | 'NON_ALLOWABLE' | null {
  return [...value.entries].reverse().find((entry) => entry.type === 'CLASSIFIED')?.classification ?? null;
}
