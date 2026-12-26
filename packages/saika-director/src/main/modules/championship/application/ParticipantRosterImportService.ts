// SPDX-License-Identifier: Apache-2.0
import type { RosterHistory, RosterImportCommit, RosterImportInput, RosterPreview } from '@/shared/ipc/contracts';

import type { IParticipantRosterRepository } from '../domain/IParticipantRosterRepository';
import { planRosterImport, rosterReviewDigest, rosterSource } from './planRosterImport';

/** Compares and applies a registration file against the same event ledger. */
export class ParticipantRosterImportService {
  constructor(
    private readonly roster: IParticipantRosterRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  preview(input: RosterImportInput): RosterPreview {
    return this.roster.transaction(() => this.plan(input).review);
  }

  apply(input: RosterImportCommit): void {
    this.roster.transaction(() => {
      const { review, planned, file } = this.plan(input);
      if (!planned.length && (!file || this.roster.hasOriginal(input.eventId, file.sha256, file.encoding))) return;
      if (review.digest !== input.digest)
        throw new Error('The roster changed. Preview the CSV again before applying it.');
      if (file) this.roster.saveOriginal(input.eventId, file, this.now().toISOString());
      if (!planned.length) return;
      this.roster.saveParticipants(planned.map((p) => p.participant));
      for (const { row, participant } of planned)
        if (row.action === 'ADD' || row.action === 'LINK')
          this.roster.bindRow(row.externalRowId, input.eventId, participant.id.value);
      const saved = planned.map(({ row, participant }) => ({
        ...row,
        participantId: participant.id.value,
        candidates: [],
      }));
      this.roster.addImport(input.eventId, this.now().toISOString(), JSON.stringify(saved), file?.sha256 ?? null);
    });
  }

  history({ eventId }: { eventId: string }): RosterHistory {
    return this.roster.history(eventId);
  }

  private plan(input: RosterImportInput) {
    const { eventId } = input;
    const { csv, file } = rosterSource(input);
    if (!this.roster.eventExists(eventId)) throw new Error('Roster event not found');
    const { rows, planned } = planRosterImport(
      eventId,
      csv,
      this.roster.participants(eventId),
      this.roster.bindings(eventId),
    );
    const digest = rosterReviewDigest(eventId, this.roster.lastImportSequence(eventId), rows, file);
    return { review: { digest, rows }, planned, file };
  }
}
