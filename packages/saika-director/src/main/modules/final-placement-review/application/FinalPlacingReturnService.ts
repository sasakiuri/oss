// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import type { IEventEvidenceOriginals } from '@/main/modules/evidence-files';
import type { IChampionshipRecordReader } from '@/main/modules/championship';
import type { IEventResultRows, FinalResultsSnapshot } from '@/main/modules/results';
import {
  FinalPlacingReturnPaperSchema,
  type FiledPlacingReturn,
  type FinalPlacingReturnPaper,
} from '@/shared/ipc/contracts/finalPlacementReview.contract';

import { assertPlacingReturn, assertSameFiling } from '../domain/FinalPlacingReturn';
import type { IFinalPlacingReturnRepository } from '../domain/IFinalPlacingReturnRepository';

/** Files supplementary placing returns from the originals attached to a Final's event. */
export class FinalPlacingReturnService {
  constructor(
    private readonly returns: IFinalPlacingReturnRepository,
    private readonly originals: IEventEvidenceOriginals,
    private readonly records: {
      championshipRecordReader: Pick<IChampionshipRecordReader, 'ruleEditionMatches'>;
      eventResultRows: Pick<IEventResultRows, 'links'>;
    },
    private readonly now: () => Date = () => new Date(),
  ) {}

  list(eventId: string) {
    const attachments = this.originals.list(eventId).map(({ fileId, fileName }) => ({ id: fileId, fileName }));
    const branches = this.returns.branches(eventId);
    return { attachments, branches: branches.map((row) => ({ ...row, ...this.original(eventId, row.fileId) })) };
  }

  file(
    input: { eventId: string; fileId: string; scoringRevision: string; officialName: string },
    snapshot: FinalResultsSnapshot,
  ): FiledPlacingReturn {
    return this.returns.write(() => {
      const original = this.original(input.eventId, input.fileId);
      const prior = this.returns.branchByReceipt(input.eventId, original.paper.receiptId);
      if (prior) {
        assertSameFiling(prior, input);
        return { ...prior, ...original };
      }
      if (input.scoringRevision !== snapshot.scoringRevision)
        throw new Error('Final scoring changed; reload before filing');
      this.check(original.paper, snapshot);
      const branch = {
        id: randomUUID(),
        fileId: input.fileId,
        scoringRevision: input.scoringRevision,
        recordedBy: input.officialName,
        recordedAt: this.now().toISOString(),
      };
      this.returns.add({ ...branch, eventId: input.eventId, receiptId: original.paper.receiptId });
      return { ...branch, ...original };
    });
  }

  forReview(id: string, snapshot: FinalResultsSnapshot): FinalPlacingReturnPaper | null {
    const branch = this.returns.branch(id, snapshot.eventId);
    if (!branch) return null;
    if (branch.scoringRevision !== snapshot.scoringRevision)
      throw new Error('Supplementary return refers to a different scoring revision');
    const { paper } = this.original(snapshot.eventId, branch.fileId);
    this.check(paper, snapshot);
    return paper;
  }

  private original(eventId: string, fileId: string) {
    const record = this.originals.find(eventId, fileId);
    if (!record) throw new Error('Supplementary return must be attached to this event');
    const content = this.originals.content(record);
    if (!content) throw new Error('Supplementary return original is missing');
    const paper = FinalPlacingReturnPaperSchema.parse(parseWireJson(content));
    return { sha256: record.sha256, fileName: record.fileName, paper };
  }

  private check(paper: FinalPlacingReturnPaper, snapshot: FinalResultsSnapshot) {
    assertPlacingReturn(paper, snapshot, {
      ruleEditionMatches: () =>
        this.records.championshipRecordReader.ruleEditionMatches(snapshot.eventId, paper.rulePack),
      filedResults: () => this.records.eventResultRows.links(paper.eventId, 'FINAL'),
    });
  }
}
