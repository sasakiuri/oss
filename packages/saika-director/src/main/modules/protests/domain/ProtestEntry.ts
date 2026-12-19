import { lifecycleStatus, lifecycleAllows, type Lifecycle } from '@/shared/procedureLifecycle';
import type { ProtestCaseDto } from '@/shared/ipc/contracts';
import { requiredText } from '@/main/domain/guards';
import { PROTEST_ENTRY_TYPES } from '@/shared/ipc/contracts/protests.contract';

export type ProtestEntryType = (typeof PROTEST_ENTRY_TYPES)[number];

export class ProtestEntry {
  private constructor(
    readonly id: string,
    readonly caseId: string,
    readonly type: ProtestEntryType,
    readonly statement: string,
    readonly officialName: string,
    readonly ruleReference: string | null,
    readonly occurredAt: Date,
    readonly recordedAt: Date,
  ) {
    Object.freeze(this);
  }

  static create(props: {
    id?: string;
    caseId: string;
    type: ProtestEntryType;
    statement: string;
    officialName: string;
    ruleReference?: string | null;
    occurredAt: Date;
    recordedAt?: Date;
  }): ProtestEntry {
    if (!PROTEST_ENTRY_TYPES.includes(props.type)) throw new Error('Protest entry type is invalid');
    return new ProtestEntry(
      props.id ?? crypto.randomUUID(),
      requiredText(props.caseId, 'caseId'),
      props.type,
      requiredText(props.statement, 'statement'),
      requiredText(props.officialName, 'officialName'),
      props.ruleReference?.trim() || null,
      new Date(props.occurredAt),
      new Date(props.recordedAt ?? new Date()),
    );
  }

  static reconstruct(
    props: Parameters<typeof ProtestEntry.create>[0] & { id: string; recordedAt: Date },
  ): ProtestEntry {
    return ProtestEntry.create(props);
  }
}

type Status = ProtestCaseDto['status'];
const decide = { from: ['OPEN'], to: 'DECIDED', refusal: 'A protest can only be decided once' } as const;
const fee = { from: ['DECIDED'], to: null, refusal: 'Record the Jury decision before the fee disposition' } as const;
const active = ['OPEN', 'DECIDED'] as const;
const transitions: Lifecycle<ProtestEntryType, Status> = {
  FORWARDED_TO_JURY: { from: active, to: null },
  DECIDED_UPHELD: decide,
  DECIDED_PARTLY_UPHELD: decide,
  DECIDED_REJECTED: decide,
  FEE_REFUNDED: fee,
  FEE_RETAINED: fee,
  NOTE: { from: active, to: null },
  CLOSED: { from: active, to: 'CLOSED' },
  VOID: { from: active, to: 'VOID' },
};

export function protestStatus(entries: readonly ProtestEntry[]): Status {
  return lifecycleStatus(transitions, 'OPEN', entries);
}
export function assertProtestEntry(status: Status, type: ProtestEntryType) {
  if (lifecycleAllows(transitions, status, type)) return;
  if (status === 'CLOSED' || status === 'VOID') throw new Error(`A ${status.toLowerCase()} protest cannot be changed`);
  throw new Error(transitions[type].refusal);
}
