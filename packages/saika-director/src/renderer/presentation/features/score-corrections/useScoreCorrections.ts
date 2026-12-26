// SPDX-License-Identifier: Apache-2.0
import { useRef, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { scoreCorrectionsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type {
  ResultScope,
  ScoreCorrectionPreviewDto,
  ScoreCorrectionRequestDto,
  ScoreCorrectionWorkspaceDto,
} from '@/shared/ipc/contracts';

interface CorrectionDraft {
  caseId: string;
  officialName: string;
  statement: string;
  changes: ScoreCorrectionRequestDto['changes'];
}

/**
 * Owns the Jury shot corrections of one result: the correction workspace, read when the result changes and after an
 * applied or withdrawn correction, the previewed correction with its confirmation, and the preview, apply and withdraw
 * commands. `onChanged` runs after a correction was applied or withdrawn and read again.
 */
export function useScoreCorrections(resultId: string, resultScope: ResultScope, onChanged: () => void) {
  const previewRevision = useRef(0);
  const [preview, setPreview] = useState<ScoreCorrectionPreviewDto | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const { busy, error, setError, run: perform } = useAsyncAction();
  const read = async (): Promise<ScoreCorrectionWorkspaceDto> =>
    unwrap(await scoreCorrectionsService.workspace({ resultId, resultScope }));
  const query = useScopedQuery(`${resultId}:${resultScope}`, {
    fetch: read,
    setError,
    failure: 'Unable to load corrections',
  });
  const workspace = query.data;
  /** Reads the workspace again as part of a command, whose failure it becomes. */
  const load = async () => query.setNewest(await read());
  const run = (action: () => Promise<void>) => perform(action, 'Correction failed');

  /** Forgets the previewed correction and its confirmation, such as after the draft changed. */
  const discardPreview = () => {
    previewRevision.current += 1;
    setPreview(null);
    setConfirmed(false);
  };

  const commands = {
    /** Previews `draft` against the Jury decision of its linked evidence. */
    preview: ({ caseId, officialName, statement, changes }: CorrectionDraft) =>
      run(async () => {
        const selected = workspace?.cases.find((item) => item.id === caseId);
        if (!selected) throw new Error('Select linked evidence with a Jury decision');
        const requested = ++previewRevision.current;
        const response = await scoreCorrectionsService.preview({
          resultId,
          resultScope,
          caseId,
          decisionId: selected.decisionId,
          officialName,
          statement,
          changes,
        });
        if (!query.visit.active || requested !== previewRevision.current) return;
        const proposed = unwrap(response);
        setConfirmed(false);
        setPreview(proposed);
      }),
    apply: (proposed: ScoreCorrectionPreviewDto) =>
      run(async () => {
        const response = await scoreCorrectionsService.apply({
          id: crypto.randomUUID(),
          request: proposed.request,
          expectedDigest: proposed.digest,
          confirmed: true,
        });
        unwrap(response);
        setPreview(null);
        setConfirmed(false);
        await load();
        onChanged();
      }),
    withdraw: (applicationId: string, { officialName, statement }: { officialName: string; statement: string }) =>
      run(async () => {
        const response = await scoreCorrectionsService.withdraw({
          id: crypto.randomUUID(),
          applicationId,
          officialName,
          statement,
        });
        unwrap(response);
        await load();
        onChanged();
      }),
  };

  return { workspace, preview, confirmed, setConfirmed, busy, error, discardPreview, commands };
}
