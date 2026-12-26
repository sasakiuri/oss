// SPDX-License-Identifier: Apache-2.0
import type { FiledPlacingReturn, FinalPlacementReviewStatusDto } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';
import { fullWidthInputClass } from '../shared/common/formClasses';
import type { ReturnRegister } from './placementRanks';

/** The supplementary returns: filing one from an event evidence original, and the one the review uses. */
export function SupplementaryReturns({
  register,
  results,
  attachmentId,
  onAttachmentChange,
  fileDisabled,
  onFile,
  selectedId,
  selectedReturn,
  onChoose,
  onOpen,
}: {
  register: ReturnRegister | null;
  results: FinalPlacementReviewStatusDto['results'];
  attachmentId: string;
  onAttachmentChange: (attachmentId: string) => void;
  fileDisabled: boolean;
  onFile: () => void;
  selectedId: string;
  selectedReturn: FiledPlacingReturn | undefined;
  onChoose: (branch: FiledPlacingReturn | undefined) => void;
  onOpen: () => void;
}) {
  return (
    <section className="space-y-2">
      {!register ? (
        <Button type="button" size="sm" variant="secondary" onClick={onOpen}>
          Supplementary returns
        </Button>
      ) : (
        <>
          <label className="block text-xs">
            Event evidence original
            <select
              className={fullWidthInputClass}
              value={attachmentId}
              onChange={(e) => onAttachmentChange(e.target.value)}
            >
              <option value="">Select an original</option>
              {register.attachments.map((file) => (
                <option key={file.id} value={file.id}>
                  {file.fileName}
                </option>
              ))}
            </select>
          </label>
          <Button type="button" size="sm" disabled={fileDisabled} onClick={onFile}>
            File supplementary return
          </Button>
          <label className="block text-xs">
            Return used for this review
            <select
              className={fullWidthInputClass}
              value={selectedId}
              onChange={(e) => onChoose(register.branches.find((branch) => branch.id === e.target.value))}
            >
              <option value="">Choose a filed return</option>
              {register.branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.fileName} · {branch.paper.receiptId}
                </option>
              ))}
            </select>
          </label>
          {selectedReturn && (
            <div className="space-y-1 text-xs">
              <p>
                Rule {selectedReturn.paper.ruleReference} · {selectedReturn.paper.rulePack.id}
              </p>
              <p>Original SHA-256 {selectedReturn.sha256}</p>
              <ul>
                {selectedReturn.paper.rows.map((row) => (
                  <li key={row.resultId}>
                    {results.find((result) => result.id === row.resultId)?.playerName} · Supplementary scores{' '}
                    {row.supplementalScoresX10.map((score) => (score / 10).toFixed(1)).join(', ')} · Place {row.rank}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
