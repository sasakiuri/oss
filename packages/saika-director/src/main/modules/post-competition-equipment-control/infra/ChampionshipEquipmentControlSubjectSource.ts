import type { IChampionshipRecordReader } from '@/main/modules/championship';

import type {
  EquipmentControlSubject,
  IEquipmentControlSubjectSource,
} from '../application/EquipmentControlSubjectSource';

/** Reads the event participant an equipment check selects from the championship module. */
export class ChampionshipEquipmentControlSubjectSource implements IEquipmentControlSubjectSource {
  constructor(private readonly championships: Pick<IChampionshipRecordReader, 'participantReference'>) {}

  find(eventId: string, participantId: string): EquipmentControlSubject | null {
    const record = this.championships.participantReference(participantId);
    if (!record || record.eventId !== eventId) return null;
    return {
      championshipId: record.championshipId,
      eventId: record.eventId,
      eventName: record.eventName,
      eventType: record.eventType,
      round: record.round,
      participantId: record.participantId,
      athleteName: record.playerName,
      startNumber: record.startNumber,
      gender: record.gender,
    };
  }
}
