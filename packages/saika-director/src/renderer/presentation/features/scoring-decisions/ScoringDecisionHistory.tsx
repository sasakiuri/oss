// SPDX-License-Identifier: Apache-2.0
import type { ScoringDecisionDto } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';
import { fullWidthInputClass } from '../shared/common/formClasses';

/** The append-only decision history, with the revocation of an active decision. */
export function ScoringDecisionHistory({
  decisions,
  loading,
  revokeTargetId,
  onRevokeTarget,
  revokeReason,
  onRevokeReasonChange,
  revokeDisabled,
  onRevoke,
}: {
  decisions: ScoringDecisionDto[];
  loading: boolean;
  revokeTargetId: string | null;
  onRevokeTarget: (decisionId: string | null) => void;
  revokeReason: string;
  onRevokeReasonChange: (reason: string) => void;
  /** Whether the revocation cannot be appended yet: while busy, or without a reason or the decision attribution. */
  revokeDisabled: boolean;
  onRevoke: () => void;
}) {
  return (
    <section className="space-y-2 border-t border-vscode-border pt-4">
      <h3 className="text-[13px] font-semibold text-vscode-text">Decision history</h3>
      {loading && <p className="text-xs text-vscode-text-muted">Loading…</p>}
      {!loading && decisions.length === 0 && (
        <p className="text-xs text-vscode-text-muted">No manual scoring decisions.</p>
      )}
      {decisions.map((decision) => (
        <div key={decision.id} className="rounded-[3px] border border-vscode-border bg-vscode-bg p-3 text-xs">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className={decision.active ? 'font-semibold text-vscode-text' : 'text-vscode-dimmed'}>
                {decision.type.replaceAll('_', ' ')}
              </span>
              <span className="ml-2 text-vscode-text-muted">
                {decision.active ? 'Active' : decision.type === 'REVOCATION' ? 'Audit entry' : 'Revoked'}
              </span>
            </div>
            {decision.active && decision.type !== 'REVOCATION' && (
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  onRevokeTarget(decision.id);
                  onRevokeReasonChange('');
                }}
              >
                Revoke
              </Button>
            )}
          </div>
          <p className="mt-1 text-vscode-text">{decision.publicRemark}</p>
          <p className="mt-1 text-vscode-text-muted">
            Rule {decision.ruleReference}
            {decision.incidentReportNumber ? ` · IR ${decision.incidentReportNumber}` : ''} · {decision.officialName}
          </p>
          {(decision.pointsX10 !== null || decision.seriesIndex !== null || decision.shotIndex !== null) && (
            <p className="mt-1 text-vscode-text-muted">
              {decision.pointsX10 !== null ? `−${(decision.pointsX10 / 10).toFixed(1)} points` : ''}
              {decision.applicationPolicy === 'RESULT_TOTAL' && ' · Result total'}
              {decision.applicationPolicy === 'SERIES_TOTAL' && ' · Series total'}
              {decision.seriesIndex !== null ? ` · Series ${decision.seriesIndex + 1}` : ''}
              {decision.shotIndex !== null ? ` · Shot ${decision.shotIndex + 1}` : ''}
            </p>
          )}
        </div>
      ))}

      {revokeTargetId && (
        <div className="space-y-2 rounded-[3px] border border-vscode-error/50 bg-vscode-error/5 p-3">
          <label className="block text-xs text-vscode-text-muted">
            Revocation reason
            <textarea
              className={`${fullWidthInputClass} mt-1 min-h-14 resize-y`}
              required
              value={revokeReason}
              onChange={(event) => onRevokeReasonChange(event.target.value)}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => onRevokeTarget(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="danger" disabled={revokeDisabled} onClick={onRevoke}>
              Append revocation
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
