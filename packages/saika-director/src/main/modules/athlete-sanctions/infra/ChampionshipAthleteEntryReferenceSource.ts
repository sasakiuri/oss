import type { IChampionshipRecordReader, ParticipantReferenceRecord } from '@/main/modules/championship';

import type {
  AthleteEntryReference,
  AthleteEventReference,
  IAthleteEntryReferenceSource,
} from '../application/AthleteEntryReferenceSource';

/** Reads the athlete entries and events that sanctions refer to from the championship module. */
export class ChampionshipAthleteEntryReferenceSource implements IAthleteEntryReferenceSource {
  constructor(
    private readonly championships: Pick<
      IChampionshipRecordReader,
      | 'championship'
      | 'eventReference'
      | 'participantReference'
      | 'eventParticipantReferences'
      | 'championshipParticipantReferences'
    >,
  ) {}

  championshipExists(championshipId: string): boolean {
    return this.championships.championship(championshipId) !== undefined;
  }

  findEvent(eventId: string): AthleteEventReference | null {
    return this.championships.eventReference(eventId) ?? null;
  }

  findParticipant(participantId: string): AthleteEntryReference | null {
    const record = this.championships.participantReference(participantId);
    return record ? toEntryReference(record) : null;
  }

  findParticipantsByEvent(eventId: string): AthleteEntryReference[] {
    return this.championships.eventParticipantReferences(eventId).map(toEntryReference);
  }

  findParticipantsByChampionship(championshipId: string): AthleteEntryReference[] {
    return this.championships.championshipParticipantReferences(championshipId).map(toEntryReference);
  }
}

function toEntryReference(record: ParticipantReferenceRecord): AthleteEntryReference {
  return {
    participantId: record.participantId,
    eventId: record.eventId,
    eventName: record.eventName,
    championshipId: record.championshipId,
    playerName: record.playerName,
    issfId: record.issfId,
    entryStatus: record.entryStatus,
  };
}
