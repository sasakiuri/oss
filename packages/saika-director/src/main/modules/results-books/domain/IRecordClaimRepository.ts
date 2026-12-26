// SPDX-License-Identifier: Apache-2.0
import type { RecordClaim, RecordClaimEntry } from './ResultsBookModels';

/** A championship's record claims and the append-only entries of their verification. */
export interface IRecordClaimRepository {
  appendRecordClaim(claim: RecordClaim): void;
  appendRecordClaimEntry(entry: RecordClaimEntry): void;
  findRecordClaims(championshipId: string): RecordClaim[];
  findRecordClaimById(claimId: string): RecordClaim | null;
  findRecordClaimEntries(claimIds: readonly string[]): Map<string, RecordClaimEntry[]>;
}
