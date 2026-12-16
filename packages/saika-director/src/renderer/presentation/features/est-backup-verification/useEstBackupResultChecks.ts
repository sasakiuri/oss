import { useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { estBackupVerificationService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type {
  EstBackupCheckPreviewDto,
  EstBackupCheckReceiptDto,
  EstBackupVerificationRunDto,
} from '@/shared/ipc/contracts';

/** The retained source type that backs the checks; empty until the official chooses one. */
export type BackupEvidenceSource = '' | 'TARGET_PRINTOUT' | 'INDEPENDENT_MEMORY';

/** The signed review of the checks to record. */
export interface ResultCheckRecord {
  readonly digest: string;
  readonly evidenceSource: BackupEvidenceSource;
  readonly officialName: string;
  readonly statement: string;
}

/**
 * Owns the RTS checks of one EST backup verification run: the previewed checks, the selected results (the ready ones
 * after each preview), the review confirmation and the receipt of the recorded checks. A preview clears the review
 * confirmation; recording previews the checks again. One busy flag and one error cover both commands.
 */
export function useEstBackupResultChecks(run: EstBackupVerificationRunDto) {
  const [preview, setPreview] = useState<EstBackupCheckPreviewDto | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const { busy, error, run: act } = useAsyncAction();
  const [receipt, setReceipt] = useState<EstBackupCheckReceiptDto | null>(null);
  const load = async () => {
    const checks = unwrap(await estBackupVerificationService.previewChecks({ eventId: run.eventId, runId: run.id }));
    setPreview(checks);
    setSelected(
      checks.items.filter((item) => item.state === 'READY').flatMap((item) => (item.resultId ? [item.resultId] : [])),
    );
    setReviewed(false);
  };

  return {
    preview,
    selected,
    setSelected,
    reviewed,
    setReviewed,
    receipt,
    busy,
    error,
    previewChecks: () => act(load),
    /** Records the selected results as RTS checks and previews the checks again. */
    recordChecks: ({ digest, evidenceSource, officialName, statement }: ResultCheckRecord) =>
      act(async () => {
        if (!evidenceSource) return;
        const response = await estBackupVerificationService.applyChecks({
          eventId: run.eventId,
          runId: run.id,
          digest,
          resultIds: selected,
          evidenceSource,
          officialName,
          statement,
          manualInterventionsReviewed: true,
        });
        setReceipt(unwrap(response));
        await load();
      }),
  };
}
