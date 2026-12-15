import type { AppendQualificationMalfunctionEntryPayload } from '@/shared/ipc/contracts';

import type { IQualificationMalfunctionRepository } from '../domain/IQualificationMalfunctionRepository';
import {
  QualificationMalfunctionEntry,
  qualificationMalfunctionStatus,
  type QualificationMalfunctionCase,
  type QualificationMalfunctionOfficialRole,
} from '../domain/QualificationMalfunctionCase';
import {
  assertQualificationMalfunctionPolicyEntry,
  assertQualificationMalfunctionTransition,
} from '../domain/QualificationMalfunctionWorkflow';

/** A score settlement of a malfunction case, or the withdrawal of one, with the artifact that carries it. */
export interface MalfunctionScoreLedgerEntry {
  readonly caseId: string;
  readonly artifactId: string;
  readonly officialName: string;
  readonly officialRole: QualificationMalfunctionOfficialRole;
  readonly statement: string;
  readonly recordedAt: Date;
}

/**
 * The malfunction case ledger as the score application uses it. Settlements and their withdrawals follow the same
 * workflow and policy rules as every other entry of the case.
 */
export class QualificationMalfunctionScoreLedger {
  constructor(private readonly repository: IQualificationMalfunctionRepository) {}

  /** The case with its entries, or null when it does not exist. */
  read(
    caseId: string,
  ): { readonly value: QualificationMalfunctionCase; readonly entries: QualificationMalfunctionEntry[] } | null {
    const value = this.repository.findCaseById(caseId);
    return value ? { value, entries: this.repository.findEntries([value.id]).get(value.id) ?? [] } : null;
  }

  /** Records that a score application settled the case's scoring. */
  recordScoreSettlement(input: MalfunctionScoreLedgerEntry): void {
    const { value, entries } = this.require(input.caseId);
    assertQualificationMalfunctionTransition(qualificationMalfunctionStatus(entries), 'SCORE_SETTLED');
    this.append(value, entries, 'SCORE_SETTLED', input);
  }

  /**
   * Records the withdrawal of a score application: settled scoring is reopened, otherwise the withdrawal is a note.
   * A void case keeps the note too, so its audit trail shows the withdrawal (owner decision #17).
   */
  recordScoreApplicationWithdrawal(input: MalfunctionScoreLedgerEntry): void {
    const { value, entries } = this.require(input.caseId);
    const status = qualificationMalfunctionStatus(entries);
    const type = status === 'SETTLED' || status === 'COMPLETED' ? 'SCORE_REOPENED' : 'NOTE';
    if (status !== 'VOID') assertQualificationMalfunctionTransition(status, type);
    this.append(value, entries, type, input);
  }

  transaction<T>(work: () => T): T {
    return this.repository.transaction(work);
  }

  private require(caseId: string) {
    const found = this.read(caseId);
    if (!found) throw new Error(`Qualification malfunction case ${caseId} not found`);
    return found;
  }

  private append(
    value: QualificationMalfunctionCase,
    entries: readonly QualificationMalfunctionEntry[],
    type: 'SCORE_SETTLED' | 'SCORE_REOPENED' | 'NOTE',
    input: MalfunctionScoreLedgerEntry,
  ): void {
    const entry: AppendQualificationMalfunctionEntryPayload = {
      caseId: value.id,
      type,
      statement: input.statement,
      officialName: input.officialName,
      officialRole: input.officialRole,
      artifactId: input.artifactId,
    };
    assertQualificationMalfunctionPolicyEntry(value, entries, entry);
    this.repository.appendEntry(
      QualificationMalfunctionEntry.create({
        caseId: value.id,
        type,
        artifactId: input.artifactId,
        officialName: input.officialName,
        officialRole: input.officialRole,
        statement: input.statement,
        recordedAt: input.recordedAt,
      }),
    );
  }
}
