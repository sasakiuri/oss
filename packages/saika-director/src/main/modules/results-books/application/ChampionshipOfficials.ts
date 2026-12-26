// SPDX-License-Identifier: Apache-2.0
import { optionalText, requiredText } from '@/main/domain/guards';
import type { IOfficialSigningPolicy } from '@/main/modules/official-signing';

import type { IChampionshipOfficialLedger } from '../domain/IChampionshipOfficialLedger';
import type { ChampionshipOfficialEntry } from '../domain/ResultsBookModels';
import { activeChampionshipOfficials, type ChampionshipOfficialRole } from '../domain/ResultsBookPolicy';

/** Appoints and revokes a championship's officials in their ledger. */
export class ChampionshipOfficials {
  constructor(
    private readonly ledger: IChampionshipOfficialLedger,
    private readonly signing: Pick<IOfficialSigningPolicy, 'resolveAccount'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Every appointment and revocation, in recorded order. */
  entries(championshipId: string): ChampionshipOfficialEntry[] {
    return this.ledger.findOfficialEntries(championshipId);
  }

  /** The appointments no later entry revoked. */
  active(championshipId: string): ChampionshipOfficialEntry[] {
    return activeChampionshipOfficials(this.entries(championshipId));
  }

  appoint(input: {
    championshipId: string;
    role: ChampionshipOfficialRole;
    officialName: string;
    organization?: string;
    statement: string;
    recordedBy: string;
    officialActorId?: string;
  }): void {
    const account = input.officialActorId ? this.signing.resolveAccount(input.officialActorId) : null;
    const officialName = account?.name ?? requiredText(input.officialName, 'officialName');
    const active = this.active(input.championshipId);
    if (
      active.some(
        (entry) =>
          entry.role === input.role &&
          (entry.officialName === officialName || (account && entry.officialActorId === account.id)),
      )
    ) {
      throw new Error('This official already has an active appointment in that role');
    }
    this.ledger.appendOfficialEntry({
      id: crypto.randomUUID(),
      championshipId: input.championshipId,
      operation: 'APPOINT',
      role: input.role,
      officialName,
      officialActorId: account?.id ?? null,
      organization: optionalText(input.organization),
      statement: requiredText(input.statement, 'statement'),
      recordedBy: requiredText(input.recordedBy, 'recordedBy'),
      recordedAt: this.now(),
      reversesEntryId: null,
    });
  }

  revoke(input: { championshipId: string; appointmentId: string; statement: string; recordedBy: string }): void {
    const appointment = this.active(input.championshipId).find((entry) => entry.id === input.appointmentId);
    if (!appointment) throw new Error('The selected official appointment is not active');
    this.ledger.appendOfficialEntry({
      ...appointment,
      id: crypto.randomUUID(),
      operation: 'REVOKE',
      statement: requiredText(input.statement, 'statement'),
      recordedBy: requiredText(input.recordedBy, 'recordedBy'),
      recordedAt: this.now(),
      reversesEntryId: appointment.id,
    });
  }
}
