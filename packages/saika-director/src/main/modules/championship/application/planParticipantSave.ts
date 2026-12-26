// SPDX-License-Identifier: Apache-2.0
import type { SaveParticipantsPayload } from '@/shared/ipc/contracts';
import { EventId } from '../domain/EventId';
import { Participant } from '../domain/Participant';
import { ParticipantId } from '../domain/ParticipantId';

export function planParticipantSave(input: SaveParticipantsPayload, existing: readonly Participant[]) {
  const eventId = EventId.create(input.eventId);
  const byId = new Map(existing.map((participant) => [participant.id.value, participant]));
  const idsToDelete = new Set(byId.keys());

  for (const { id } of input.participants) {
    if (!id) continue;
    if (!byId.has(id)) throw new Error(`Participant ${id} does not belong to event ${input.eventId}`);
    if (!idsToDelete.delete(id)) throw new Error(`Input contains duplicate participant ID: ${id}`);
  }

  const toSave = input.participants.map((row, index) =>
    participantFromRow(row, index, eventId, row.id ? byId.get(row.id) : undefined),
  );

  // Every omitted ID needs exactly one explicit deletion confirmation.
  const confirmedIds = input.participantIdsToDelete ?? [];
  const confirmed = new Set(confirmedIds);
  if (
    confirmed.size !== confirmedIds.length ||
    confirmed.size !== idsToDelete.size ||
    confirmedIds.some((id) => !idsToDelete.has(id))
  ) {
    throw new Error('Participant deletion list does not match the participants omitted from this save');
  }

  return { toSave, idsToDelete };
}

export function participantFromRow(
  row: SaveParticipantsPayload['participants'][number],
  sortOrder: number,
  eventId: EventId,
  existing?: Participant,
): Participant {
  const entry = existing?.officialEntry;
  const storedTeamName = row.teamId === null ? null : entry?.teamName;
  return Participant.create(
    existing?.id ?? ParticipantId.generate(),
    eventId,
    row.playerName,
    row.affiliation,
    row.logoPath ?? existing?.logoPath,
    sortOrder,
    row.familyName ?? existing?.familyName,
    {
      startNumber: row.startNumber === undefined ? entry?.startNumber : row.startNumber,
      issfId: row.issfId === undefined ? entry?.issfId : row.issfId,
      nationCode: row.nationCode === undefined ? entry?.nationCode : row.nationCode,
      gender: row.gender ?? entry?.gender,
      entryStatus: row.entryStatus ?? entry?.entryStatus,
      teamId: row.teamId === undefined ? entry?.teamId : row.teamId,
      teamName: row.teamName === undefined ? storedTeamName : row.teamName,
    },
  );
}
