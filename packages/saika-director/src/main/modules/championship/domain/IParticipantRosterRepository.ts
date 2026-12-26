// SPDX-License-Identifier: Apache-2.0
import type { RosterHistory } from '@/shared/ipc/contracts';

import type { Participant } from './Participant';

/** An event's participants as linked to external registration rows, its import ledger and the filed originals. */
export interface IParticipantRosterRepository {
  /** Runs the work in one transaction. */
  transaction<T>(work: () => T): T;
  eventExists(eventId: string): boolean;
  participants(eventId: string): Participant[];
  bindings(eventId: string): { id: string; roster_row_id: string }[];
  lastImportSequence(eventId: string): number | null;
  hasOriginal(eventId: string, sha256: string, encoding: string): boolean;
  saveOriginal(eventId: string, file: { bytes: Buffer; encoding: string; sha256: string }, recordedAt: string): void;
  saveParticipants(participants: readonly Participant[]): void;
  /** Links a participant to an external row unless it is already linked. */
  bindRow(externalRowId: string, eventId: string, participantId: string): void;
  addImport(eventId: string, recordedAt: string, rowsJson: string, sourceSha256: string | null): void;
  history(eventId: string): RosterHistory;
}
