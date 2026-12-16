import { useState, type FormEvent } from 'react';

import { Button } from '../shared/common/Button';
import { Modal } from '../shared/common/Modal';
import { fullWidthInputClass } from '@/renderer/presentation/features/shared/common/formClasses';
import { InlineError } from '../shared/common/InlineError';
import { PlacementRanksTable } from './PlacementRanksTable';
import { PlacementReviewHistory } from './PlacementReviewHistory';
import { SupplementaryReturns } from './SupplementaryReturns';
import { useFinalPlacementReview } from './useFinalPlacementReview';

interface FinalPlacementReviewPanelProps {
  eventId: string;
  eventName?: string;
  onClose: () => void;
  onChanged: () => void;
}

export function FinalPlacementReviewPanel({ eventId, eventName, onClose, onChanged }: FinalPlacementReviewPanelProps) {
  const placement = useFinalPlacementReview(eventId, onChanged);
  const { status, loading, busy: saving, error, ruleReference, commands } = placement;
  const [statement, setStatement] = useState('Final placements reviewed against elimination and shoot-off history');
  const [officialName, setOfficialName] = useState('');
  const [revokeReason, setRevokeReason] = useState('');
  const [showRevocation, setShowRevocation] = useState(false);

  const handleRecord = async (event: FormEvent) => {
    event.preventDefault();
    await commands.record({ statement, officialName });
  };

  const handleRevoke = () =>
    commands.revoke({ reason: revokeReason, officialName }, () => {
      setShowRevocation(false);
      setRevokeReason('');
    });

  return (
    <Modal isOpen onClose={onClose} title={`Final placement review — ${eventName ?? 'Final'}`}>
      <div className="space-y-5">
        {loading && <p className="text-[13px] text-vscode-text-muted">Loading…</p>}
        {error && (
          <InlineError as="div" size="13px">
            {error}
          </InlineError>
        )}

        {status && (
          <>
            <section className="rounded-[3px] border border-vscode-border bg-vscode-bg p-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="text-vscode-text-muted">Scoring snapshot</span>
                <code className="text-vscode-text">{status.scoringRevision.slice(0, 12)}</code>
              </div>
              {status.currentReview ? (
                <p className="mt-2 text-vscode-success">
                  Current review recorded by {status.currentReview.officialName}
                </p>
              ) : status.reviewRequired ? (
                <p className="mt-2 text-vscode-warning">A current placement review is required.</p>
              ) : (
                <p className="mt-2 text-vscode-text-muted">No score intervention currently requires review.</p>
              )}
              {status.issues.map((issue) => (
                <p key={issue} className="mt-1 text-vscode-warning">
                  {issue}
                </p>
              ))}
            </section>

            <form
              onSubmit={(event) => void handleRecord(event)}
              className="space-y-3"
              aria-label="Record Final placement review"
            >
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-[13px] font-semibold text-vscode-text">Explicit placements</h3>
                <Button size="sm" variant="secondary" onClick={placement.restoreSourceRanks}>
                  Restore source ranks
                </Button>
              </div>
              <PlacementRanksTable results={status.results} ranks={placement.ranks} onRankChange={placement.setRank} />

              <SupplementaryReturns
                register={placement.register}
                results={status.results}
                attachmentId={placement.attachmentId}
                onAttachmentChange={placement.setAttachmentId}
                fileDisabled={saving || !placement.attachmentId || !officialName.trim()}
                onFile={() => void commands.fileReturn(officialName)}
                selectedId={placement.selectedId}
                selectedReturn={placement.selectedReturn}
                onChoose={placement.chooseReturn}
                onOpen={() => void commands.openReturns()}
              />
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs text-vscode-text-muted">
                  ISSF rule reference
                  <input
                    className={`${fullWidthInputClass} mt-1`}
                    required
                    value={ruleReference}
                    onChange={(event) => placement.setRuleReference(event.target.value)}
                  />
                </label>
                <label className="text-xs text-vscode-text-muted">
                  Official / Jury member
                  <input
                    className={`${fullWidthInputClass} mt-1`}
                    required
                    value={officialName}
                    onChange={(event) => setOfficialName(event.target.value)}
                  />
                </label>
              </div>
              <label className="block text-xs text-vscode-text-muted">
                Review statement
                <textarea
                  className={`${fullWidthInputClass} mt-1 min-h-14 resize-y`}
                  required
                  value={statement}
                  onChange={(event) => setStatement(event.target.value)}
                />
              </label>
              <div className="flex justify-end gap-2">
                {status.currentReview && (
                  <Button type="button" size="sm" variant="danger" onClick={() => setShowRevocation(true)}>
                    Revoke current review
                  </Button>
                )}
                <Button type="submit" size="sm" disabled={saving || status.results.length === 0}>
                  {saving ? 'Saving…' : status.currentReview ? 'Record amended placements' : 'Record placement review'}
                </Button>
              </div>
            </form>

            {showRevocation && status.currentReview && (
              <section className="space-y-2 rounded-[3px] border border-vscode-error/50 bg-vscode-error/5 p-3">
                <label className="block text-xs text-vscode-text-muted">
                  Revocation reason
                  <textarea
                    className={`${fullWidthInputClass} mt-1 min-h-14 resize-y`}
                    required
                    value={revokeReason}
                    onChange={(event) => setRevokeReason(event.target.value)}
                  />
                </label>
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="secondary" onClick={() => setShowRevocation(false)}>
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={saving || !revokeReason.trim() || !officialName.trim() || !ruleReference.trim()}
                    onClick={() => void handleRevoke()}
                  >
                    Append revocation
                  </Button>
                </div>
              </section>
            )}

            <PlacementReviewHistory history={status.reviewHistory} />
          </>
        )}
      </div>
    </Modal>
  );
}
