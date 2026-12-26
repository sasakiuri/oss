// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { estBackupVerificationService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type {
  EstBackupColumnMappingDto,
  EstBackupRecordImportReceiptDto,
  EstBackupVerificationRunDto,
  ResultScope,
} from '@/shared/ipc/contracts';

import { verificationInput, type BackupVerificationDraft } from './backupVerificationDraft';

type ImportedRecords = Extract<EstBackupRecordImportReceiptDto, { status: 'IMPORTED' }>;

const noRuns: EstBackupVerificationRunDto[] = [];

/**
 * Owns the EST backup verifications of one event and result scope: the retained runs, the comparison and the import
 * of a backup file. One error covers them. A failed list shows its error until a command clears it; a successful
 * list leaves the shown error.
 */
export function useEstBackupVerifications(eventId: string, resultScope: ResultScope) {
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const runs = useScopedQuery(`${eventId}:${resultScope}`, {
    fetch: async () =>
      unwrap(await estBackupVerificationService.list({ eventId })).filter(
        (run) => (run.resultScope ?? 'QUALIFICATION') === resultScope,
      ),
    setError: (message) => {
      if (message !== null) setError(message);
    },
    failure: 'Failed to load EST backup verifications',
  });

  /** Compares the draft's records with the official results, retains the run and lists the runs again. */
  const compare = async (draft: BackupVerificationDraft) => {
    try {
      unwrap(await estBackupVerificationService.verify(verificationInput(draft, eventId, resultScope)));
      setError(null);
      await runs.reload();
    } catch (caught) {
      setError(errorMessage(caught, 'Invalid backup input'));
    }
  };

  /**
   * Imports a backup file, with the column mapping of a delimited file. `onImported` receives the imported records;
   * a cancelled import changes nothing.
   */
  const importRecords = async (
    mapping: EstBackupColumnMappingDto | undefined,
    onImported: (imported: ImportedRecords) => void,
  ) => {
    setImporting(true);
    try {
      const response = await estBackupVerificationService.captureRecords({
        eventId,
        ...(mapping ? { mapping } : {}),
      });
      const imported = unwrap(response);
      if (imported.status === 'CANCELLED') return;
      onImported(imported);
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught, 'Failed to import the EST backup source'));
    } finally {
      setImporting(false);
    }
  };

  return {
    runs: runs.data ?? noRuns,
    error,
    importing,
    clearError: () => setError(null),
    commands: { compare, importRecords },
  };
}
