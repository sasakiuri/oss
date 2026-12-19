import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, optionalText, validDate } from '@/main/domain/guards';
import { PROTEST_KINDS } from '@/shared/ipc/contracts/protests.contract';
import { CASE_SCOPE_TYPES } from '@/shared/ipc/contracts/caseScope.schema';

export type ProtestKind = (typeof PROTEST_KINDS)[number];
export type ProtestScopeType = (typeof CASE_SCOPE_TYPES)[number];

export interface ProtestCaseProps {
  id?: string;
  scopeType: ProtestScopeType;
  scopeId: string;
  kind: ProtestKind;
  parentProtestId?: string | null;
  subject: string;
  statement: string;
  lodgedBy: string;
  lodgedAt: Date;
  triggeringDecisionAt?: Date | null;
  formReference?: string | null;
  feePaidEuro?: number | null;
  lateAcceptanceReason?: string | null;
  openedBy: string;
  createdAt?: Date;
}

interface ProtestCaseFields {
  readonly id: string;
  readonly scopeType: ProtestScopeType;
  readonly scopeId: string;
  readonly kind: ProtestKind;
  readonly parentProtestId: string | null;
  readonly subject: string;
  readonly statement: string;
  readonly lodgedBy: string;
  readonly lodgedAt: Date;
  readonly triggeringDecisionAt: Date | null;
  readonly formReference: string | null;
  readonly feePaidEuro: number | null;
  readonly lateAcceptanceReason: string | null;
  readonly openedBy: string;
  readonly createdAt: Date;
}

export class ProtestCase extends frozenRecord<ProtestCaseFields>() {
  private constructor(fields: ProtestCaseFields) {
    super(fields);
  }

  static create(props: ProtestCaseProps): ProtestCase {
    if (!PROTEST_KINDS.includes(props.kind)) throw new Error('Protest kind is invalid');
    if (!CASE_SCOPE_TYPES.includes(props.scopeType)) throw new Error('Protest scope is invalid');
    const parentProtestId = optionalText(props.parentProtestId);
    if ((props.kind === 'APPEAL') !== Boolean(parentProtestId)) {
      throw new Error('An appeal must identify its parent protest, and only an appeal may do so');
    }
    if (
      props.feePaidEuro !== undefined &&
      props.feePaidEuro !== null &&
      (!Number.isInteger(props.feePaidEuro) || props.feePaidEuro < 0)
    ) {
      throw new Error('feePaidEuro must be a non-negative integer');
    }
    return new ProtestCase({
      id: props.id ? requiredText(props.id, 'id') : crypto.randomUUID(),
      scopeType: props.scopeType,
      scopeId: requiredText(props.scopeId, 'scopeId'),
      kind: props.kind,
      parentProtestId,
      subject: requiredText(props.subject, 'subject'),
      statement: requiredText(props.statement, 'statement'),
      lodgedBy: requiredText(props.lodgedBy, 'lodgedBy'),
      lodgedAt: validDate(props.lodgedAt, 'lodgedAt'),
      triggeringDecisionAt: props.triggeringDecisionAt
        ? validDate(props.triggeringDecisionAt, 'triggeringDecisionAt')
        : null,
      formReference: optionalText(props.formReference),
      feePaidEuro: props.feePaidEuro ?? null,
      lateAcceptanceReason: optionalText(props.lateAcceptanceReason),
      openedBy: requiredText(props.openedBy, 'openedBy'),
      createdAt: validDate(props.createdAt ?? new Date(), 'createdAt'),
    });
  }

  static reconstruct(props: ProtestCaseProps & { id: string; createdAt: Date }): ProtestCase {
    return ProtestCase.create(props);
  }
}
