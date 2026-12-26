// SPDX-License-Identifier: Apache-2.0
import type { RulePackIdentity } from '@sasakiuri/saika-rules';
import type { ParticipantEntryStatus } from './Participant';

/** A championship's identity, name, date and venue as stored, in this key order. */
export type ChampionshipRecord = {
  readonly id: string;
  readonly name: string;
  readonly date: string;
  readonly venue: string;
};

/** Stored field names and order are significant in the elimination plan digest. */
export interface StartingEntryRecord {
  id: string;
  nation_code: string | null;
  team_id: string | null;
  entry_status: string;
}

export interface AssignedPointRecord {
  participant_id: string;
  relay_number: number;
  firing_point_number: number;
}

/** An event of a championship as stored. */
export interface EventRecord {
  readonly id: string;
  readonly name: string;
  readonly eventType: string;
  readonly round: string;
  readonly sortOrder: number;
  readonly rulePackId: string | null;
  readonly rulePackFingerprint: string | null;
}

/** The official entry of a participant as stored. */
export interface ParticipantEntryRecord {
  readonly playerName: string;
  readonly familyName: string | null;
  readonly startNumber: string | null;
  readonly issfId: string | null;
  readonly nationCode: string | null;
}

/** A participant's event, name, affiliation and entry status as stored. */
export interface ParticipantRecord {
  readonly id: string;
  readonly eventId: string;
  readonly playerName: string;
  readonly affiliation: string;
  readonly entryStatus: string;
}

/** An event with the championship it belongs to. */
export interface EventReferenceRecord {
  readonly eventId: string;
  readonly championshipId: string;
  readonly eventName: string;
}

/** A participant's entry with its event and championship, for the modules that refer to an entry. */
export interface ParticipantReferenceRecord {
  readonly participantId: string;
  readonly eventId: string;
  readonly eventName: string;
  readonly eventType: string;
  readonly round: string;
  readonly championshipId: string;
  readonly playerName: string;
  readonly issfId: string | null;
  readonly startNumber: string | null;
  readonly gender: string;
  readonly entryStatus: ParticipantEntryStatus;
}

/** An event's name and its championship's name. */
export interface EventLabels {
  readonly name: string;
  readonly championship: string;
}

/**
 * Reads championship, event and participant rows as stored, without building their aggregates, for documents and
 * displays that copy them.
 */
export interface IChampionshipRecordReader {
  ruleEditionMatches(eventId: string, rulePack: RulePackIdentity): boolean;
  championship(championshipId: string): ChampionshipRecord | undefined;
  /** The championship's events by sort order, then ID. */
  events(championshipId: string): EventRecord[];
  event(eventId: string): EventRecord | undefined;
  startingEntriesById(eventId: string): StartingEntryRecord[];
  assignedPointsByRelay(eventId: string): AssignedPointRecord[];
  /** The official entries of the championship's participants by event sort order, then their own order and ID. */
  participantEntries(championshipId: string): ParticipantEntryRecord[];
  participantEntriesById(ids: readonly string[]): ReadonlyMap<string, ParticipantEntryRecord & { entryStatus: string }>;
  participant(participantId: string): ParticipantRecord | undefined;
  eventLabels(eventId: string): EventLabels | undefined;
  eventReference(eventId: string): EventReferenceRecord | undefined;
  participantReference(participantId: string): ParticipantReferenceRecord | undefined;
  /** The event's participants by their order, then ID. */
  eventParticipantReferences(eventId: string): ParticipantReferenceRecord[];
  /** The championship's participants by event order and ID, then their own order and ID. */
  championshipParticipantReferences(championshipId: string): ParticipantReferenceRecord[];
}
