// SPDX-License-Identifier: Apache-2.0
import type { ChampionshipOfficialEntry } from './ResultsBookModels';

/** A championship's append-only ledger of official appointments and their revocations. */
export interface IChampionshipOfficialLedger {
  appendOfficialEntry(entry: ChampionshipOfficialEntry): void;
  /** Every appointment and revocation of the championship, in recorded order. */
  findOfficialEntries(championshipId: string): ChampionshipOfficialEntry[];
}
