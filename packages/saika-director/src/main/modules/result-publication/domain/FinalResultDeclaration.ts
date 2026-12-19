import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, sha256Digest } from '@/main/domain/guards';

export interface FinalResultDeclarationProps {
  readonly id?: string;
  readonly eventId: string;
  readonly snapshotRevision: string;
  readonly approvalId: string;
  readonly finalProtestsResolved: boolean;
  readonly resultProcessConfirmed: boolean;
  readonly statement: string;
  readonly officialName: string;
  readonly ruleReference?: string;
  readonly declaredAt?: Date;
}

interface FinalResultDeclarationFields {
  readonly id: string;
  readonly eventId: string;
  readonly snapshotRevision: string;
  readonly approvalId: string;
  readonly finalProtestsResolved: true;
  readonly resultProcessConfirmed: true;
  readonly statement: string;
  readonly officialName: string;
  readonly ruleReference: string;
  readonly declaredAt: Date;
}

/** Immutable declaration made after Final protests and RTS verification are complete. */
export class FinalResultDeclaration extends frozenRecord<FinalResultDeclarationFields>() {
  private constructor(fields: FinalResultDeclarationFields) {
    super(fields);
  }

  static create(props: FinalResultDeclarationProps): FinalResultDeclaration {
    if (!props.finalProtestsResolved) throw new Error('All immediate Final protests must be resolved');
    if (!props.resultProcessConfirmed) throw new Error('The Final results process must be confirmed');
    return new FinalResultDeclaration({
      id: props.id ?? crypto.randomUUID(),
      eventId: requiredText(props.eventId, 'eventId'),
      snapshotRevision: sha256Digest(props.snapshotRevision, 'snapshotRevision'),
      approvalId: requiredText(props.approvalId, 'approvalId'),
      finalProtestsResolved: true,
      resultProcessConfirmed: true,
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      ruleReference: requiredText(
        props.ruleReference ?? 'ISSF 6.14.5 / 6.17.1.7 / 6.17.1.13 / 6.17.2(i) / 6.17.3(j) / 6.18.4.2',
        'ruleReference',
      ),
      declaredAt: validDate(props.declaredAt ?? new Date()),
    });
  }

  static reconstruct(props: Required<FinalResultDeclarationProps>): FinalResultDeclaration {
    return FinalResultDeclaration.create(props);
  }
}

function validDate(value: Date): Date {
  if (!Number.isFinite(value.getTime())) throw new Error('declaredAt must be valid');
  return new Date(value.getTime());
}
