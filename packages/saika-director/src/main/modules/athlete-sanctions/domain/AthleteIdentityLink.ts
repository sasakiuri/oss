import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, optionalText, validDate } from '@/main/domain/guards';
import {
  ATHLETE_IDENTITY_LINK_ENTRY_TYPES,
  ATHLETE_IDENTITY_LINK_BASES,
} from '@/shared/ipc/contracts/athleteSanctions.contract';
import { withoutReversed } from '@/main/domain/withoutReversed';

export type AthleteIdentityLinkEntryType = (typeof ATHLETE_IDENTITY_LINK_ENTRY_TYPES)[number];
export type AthleteIdentityLinkBasis = (typeof ATHLETE_IDENTITY_LINK_BASES)[number];

interface AthleteIdentityLinkEntryFields {
  readonly id: string;
  readonly athleteIdentityId: string;
  readonly participantId: string;
  readonly eventIdSnapshot: string;
  readonly eventNameSnapshot: string;
  readonly playerNameSnapshot: string;
  readonly issfIdSnapshot: string | null;
  readonly entryType: AthleteIdentityLinkEntryType;
  readonly linkBasis: AthleteIdentityLinkBasis;
  readonly statement: string;
  readonly officialName: string;
  readonly recordedAt: Date;
  readonly reversesLinkId: string | null;
  readonly correctsLinkId: string | null;
}

export class AthleteIdentityLinkEntry extends frozenRecord<AthleteIdentityLinkEntryFields>() {
  private constructor(fields: AthleteIdentityLinkEntryFields) {
    super(fields);
  }

  static link(props: {
    id?: string;
    athleteIdentityId: string;
    participantId: string;
    eventIdSnapshot: string;
    eventNameSnapshot: string;
    playerNameSnapshot: string;
    issfIdSnapshot?: string | null;
    linkBasis: AthleteIdentityLinkBasis;
    statement: string;
    officialName: string;
    recordedAt?: Date;
    correctsLinkId?: string;
  }): AthleteIdentityLinkEntry {
    return AthleteIdentityLinkEntry.build({ ...props, entryType: 'LINKED', reversesLinkId: null });
  }

  static unlink(
    link: AthleteIdentityLinkEntry,
    props: { id?: string; statement: string; officialName: string; recordedAt?: Date },
  ): AthleteIdentityLinkEntry {
    if (link.entryType !== 'LINKED') throw new Error('Only an athlete identity link can be unlinked');
    return AthleteIdentityLinkEntry.build({
      ...props,
      athleteIdentityId: link.athleteIdentityId,
      participantId: link.participantId,
      eventIdSnapshot: link.eventIdSnapshot,
      eventNameSnapshot: link.eventNameSnapshot,
      playerNameSnapshot: link.playerNameSnapshot,
      issfIdSnapshot: link.issfIdSnapshot,
      entryType: 'UNLINKED',
      linkBasis: link.linkBasis,
      reversesLinkId: link.id,
    });
  }

  static reconstruct(props: {
    id: string;
    athleteIdentityId: string;
    participantId: string;
    eventIdSnapshot: string;
    eventNameSnapshot: string;
    playerNameSnapshot: string;
    issfIdSnapshot: string | null;
    entryType: AthleteIdentityLinkEntryType;
    linkBasis: AthleteIdentityLinkBasis;
    statement: string;
    officialName: string;
    recordedAt: Date;
    reversesLinkId: string | null;
    correctsLinkId?: string | null;
  }): AthleteIdentityLinkEntry {
    return AthleteIdentityLinkEntry.build(props);
  }

  private static build(props: {
    id?: string;
    athleteIdentityId: string;
    participantId: string;
    eventIdSnapshot: string;
    eventNameSnapshot: string;
    playerNameSnapshot: string;
    issfIdSnapshot?: string | null;
    entryType: AthleteIdentityLinkEntryType;
    linkBasis: AthleteIdentityLinkBasis;
    statement: string;
    officialName: string;
    recordedAt?: Date;
    reversesLinkId: string | null;
    correctsLinkId?: string | null;
  }): AthleteIdentityLinkEntry {
    if (!ATHLETE_IDENTITY_LINK_ENTRY_TYPES.includes(props.entryType)) throw new Error('entryType is invalid');
    if (!ATHLETE_IDENTITY_LINK_BASES.includes(props.linkBasis)) throw new Error('linkBasis is invalid');
    if ((props.entryType === 'LINKED') !== (props.reversesLinkId === null)) {
      throw new Error('Only UNLINKED entries may reverse an athlete identity link');
    }
    return new AthleteIdentityLinkEntry({
      id: props.id ? requiredText(props.id, 'id') : crypto.randomUUID(),
      athleteIdentityId: requiredText(props.athleteIdentityId, 'athleteIdentityId'),
      participantId: requiredText(props.participantId, 'participantId'),
      eventIdSnapshot: requiredText(props.eventIdSnapshot, 'eventIdSnapshot'),
      eventNameSnapshot: requiredText(props.eventNameSnapshot, 'eventNameSnapshot'),
      playerNameSnapshot: requiredText(props.playerNameSnapshot, 'playerNameSnapshot'),
      issfIdSnapshot: optionalText(props.issfIdSnapshot),
      entryType: props.entryType,
      linkBasis: props.linkBasis,
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      recordedAt: validDate(props.recordedAt ?? new Date(), 'recordedAt'),
      reversesLinkId: props.reversesLinkId ? requiredText(props.reversesLinkId, 'reversesLinkId') : null,
      correctsLinkId: props.correctsLinkId ?? null,
    });
  }
}

export function getActiveAthleteIdentityLinks(
  history: readonly AthleteIdentityLinkEntry[],
): AthleteIdentityLinkEntry[] {
  return withoutReversed(history, {
    reverses: (entry) => entry.reversesLinkId,
    isActive: (entry) => entry.entryType === 'LINKED',
  }).sort(compareEntries);
}

function compareEntries(left: AthleteIdentityLinkEntry, right: AthleteIdentityLinkEntry): number {
  return left.recordedAt.getTime() - right.recordedAt.getTime() || left.id.localeCompare(right.id);
}
