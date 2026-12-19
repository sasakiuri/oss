import { frozenRecord } from '@/main/domain/frozenRecord';
import { lifecycleStatus, lifecycleAllows, type Lifecycle } from '@/shared/procedureLifecycle';
import type { ProtestCaseDto } from '@/shared/ipc/contracts';
import { requiredText } from '@/main/domain/guards';
import { PROTEST_ENTRY_TYPES } from '@/shared/ipc/contracts/protests.contract';

export type ProtestEntryType = (typeof PROTEST_ENTRY_TYPES)[number];

interface ProtestEntryFields {
  id: string;
  caseId: string;
  type: ProtestEntryType;
  statement: string;
  officialName: string;
  ruleReference: string | null;
  occurredAt: Date;
  recordedAt: Date;
}

export class ProtestEntry extends frozenRecord<ProtestEntryFields>() {
  private constructor(fields: ProtestEntryFields) {
    super(fields);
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
    return new ProtestEntry({
      id: props.id ?? crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      type: props.type,
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      ruleReference: props.ruleReference?.trim() || null,
      occurredAt: new Date(props.occurredAt),
      recordedAt: new Date(props.recordedAt ?? new Date()),
    });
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
