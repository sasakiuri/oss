// SPDX-License-Identifier: Apache-2.0
import type { FileCommitGuard } from '@/main/shared-infra/files/writeFileAtomic';

import type { ResultsBookDocument } from '../domain/publicResultsBookContent';

export type ResultsBookDocumentFormat = 'JSON' | 'HTML' | 'PDF';
export type ResultsBookExportResult =
  | { readonly status: 'CANCELLED' }
  | {
      readonly status: 'COMPLETED';
      readonly path: string;
      readonly fileName: string;
      readonly sizeBytes: number;
      readonly sha256: string;
    };

export class BookDistributionStopped extends Error {
  constructor() {
    super('This Results Book has been withdrawn or superseded');
  }
}

export class ResultsBookPdfRenderError extends Error {
  constructor(cause: unknown) {
    super('The PDF could not be generated.', { cause });
  }
}

/** Only these descriptions may be copied to the edition history. System errors can contain private paths. */
export function describeBookExportFailure(error: unknown): string {
  if (error instanceof ResultsBookPdfRenderError || error instanceof BookDistributionStopped) return error.message;
  if (error instanceof Error && 'code' in error) {
    switch (error.code) {
      case 'EACCES':
      case 'EPERM':
      case 'EROFS':
        return 'The save location is not writable.';
      case 'ENOSPC':
        return 'The save location is out of space.';
      case 'ENOENT':
        return 'The save location could not be found.';
    }
  }
  return 'The export could not be completed.';
}

/** Saves a Results Book document as JSON, HTML or PDF. Owns no scoring or certification policy. */
export interface IResultsBookDocumentExporter {
  renderPdf(document: ResultsBookDocument): Promise<{ bytes: Buffer; rendererDigest: string }>;
  savePdf(bytes: Buffer, suggestedName: string, commit?: FileCommitGuard): Promise<ResultsBookExportResult>;
  export(
    document: ResultsBookDocument,
    format: ResultsBookDocumentFormat,
    suggestedName: string,
    commit?: FileCommitGuard,
  ): Promise<ResultsBookExportResult>;
}
