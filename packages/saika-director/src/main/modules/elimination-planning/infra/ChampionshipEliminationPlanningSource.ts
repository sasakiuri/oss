import type { IChampionshipRecordReader } from '@/main/modules/championship';
import type {
  EliminationPlanningSourceSnapshot,
  IEliminationPlanningSource,
} from '../domain/IEliminationPlanningSource';
import { sha256Json } from '@/main/domain/sha256Json';

export class ChampionshipEliminationPlanningSource implements IEliminationPlanningSource {
  constructor(
    private readonly records: Pick<
      IChampionshipRecordReader,
      'event' | 'startingEntriesById' | 'assignedPointsByRelay'
    >,
  ) {}
  get(eventId: string): EliminationPlanningSourceSnapshot | null {
    const event = this.records.event(eventId);
    if (!event) return null;
    const participants = this.records.startingEntriesById(eventId);
    const participantIds = new Set(participants.map((entry) => entry.id));
    const assignments = this.records
      .assignedPointsByRelay(eventId)
      .filter((assignment) => participantIds.has(assignment.participant_id));
    const assignedIds = new Set(assignments.map((assignment) => assignment.participant_id));
    const relayStartCounts =
      participants.length > 0 && assignedIds.size === participants.length && assignments.length === participants.length
        ? countRelays(assignments)
        : undefined;
    const source = {
      competitionTypeId: event.eventType,
      participants,
      assignments,
    };
    return {
      competitionTypeId: event.eventType,
      entryCount: participants.length,
      assignedFiringPoints: assignments.map((assignment) => assignment.firing_point_number),
      ...(relayStartCounts ? { relayStartCounts } : {}),
      sourceHash: sha256Json(source),
    };
  }
}

function countRelays(assignments: readonly { relay_number: number }[]): number[] {
  const highestRelay = Math.max(...assignments.map((assignment) => assignment.relay_number));
  return Array.from(
    { length: highestRelay },
    (_, index) => assignments.filter((assignment) => assignment.relay_number === index + 1).length,
  );
}
