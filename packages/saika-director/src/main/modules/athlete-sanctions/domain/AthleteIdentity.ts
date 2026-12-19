import { frozenRecord } from '@/main/domain/frozenRecord';
import { normalizeIssfId } from '@/shared/utils/issfId';
import { requiredText, validDate } from '@/main/domain/guards';

interface AthleteIdentityFields {
  readonly id: string;
  readonly championshipId: string;
  readonly displayName: string;
  readonly issfId: string | null;
  readonly createdBy: string;
  readonly creationStatement: string;
  readonly createdAt: Date;
}

export class AthleteIdentity extends frozenRecord<AthleteIdentityFields>() {
  private constructor(fields: AthleteIdentityFields) {
    super(fields);
  }

  static create(props: {
    id?: string;
    championshipId: string;
    displayName: string;
    issfId?: string | null;
    createdBy: string;
    creationStatement: string;
    createdAt?: Date;
  }): AthleteIdentity {
    return new AthleteIdentity({
      id: props.id ? requiredText(props.id, 'id') : crypto.randomUUID(),
      championshipId: requiredText(props.championshipId, 'championshipId'),
      displayName: requiredText(props.displayName, 'displayName'),
      issfId: normalizeIssfId(props.issfId),
      createdBy: requiredText(props.createdBy, 'createdBy'),
      creationStatement: requiredText(props.creationStatement, 'creationStatement'),
      createdAt: validDate(props.createdAt ?? new Date(), 'createdAt'),
    });
  }

  static reconstruct(props: AthleteIdentityFields): AthleteIdentity {
    return AthleteIdentity.create(props);
  }
}
