import { useState, type FormEvent } from 'react';

import type { AddScoringDecisionPayload, RankedResultDto, FinalRankedResultDto } from '@/shared/ipc/contracts';

import { Modal } from '../shared/common/Modal';

import { ScoreCorrectionPanel } from '../score-corrections/ScoreCorrectionPanel';
import { InlineError } from '../shared/common/InlineError';
import { ScoringDecisionForm } from './ScoringDecisionForm';
import { ScoringDecisionHistory } from './ScoringDecisionHistory';
import {
  decisionPayload,
  initialDraft,
  revocationPayload,
  withDeductionPolicy,
  type ScoringDecisionDraft,
} from './scoringDecisionDraft';
import { useScoringDecisions } from './useScoringDecisions';

interface ScoringDecisionPanelProps {
  result: {
    id: string;
    playerName: string;
    status: RankedResultDto['status'] | FinalRankedResultDto['status'];
    baseTotalScore: number;
    totalScore: number;
    classificationCode: 'DSQ' | 'DQB' | 'AD_DSQ' | null;
    seriesShotCounts?: readonly number[];
    placementReviewRequired?: boolean;
  };
  resultScope: AddScoringDecisionPayload['resultScope'];
  onClose: () => void;
  onChanged: () => void;
}

export function ScoringDecisionPanel({ result, resultScope, onClose, onChanged }: ScoringDecisionPanelProps) {
  const { decisions, loading, busy: saving, error, commands } = useScoringDecisions(result.id, resultScope, onChanged);
  const [draft, setDraft] = useState<ScoringDecisionDraft>(() => initialDraft(resultScope));
  const [revokeTargetId, setRevokeTargetId] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const change = (update: Partial<ScoringDecisionDraft>) => setDraft((current) => ({ ...current, ...update }));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    await commands.add(decisionPayload(draft, result.id, resultScope), () =>
      change({ publicRemark: '', internalNote: '' }),
    );
  };

  const handleRevoke = async () => {
    if (!revokeTargetId) return;
    await commands.revoke(revocationPayload(draft, revokeTargetId, revokeReason), () => {
      setRevokeTargetId(null);
      setRevokeReason('');
    });
  };

  return (
    <Modal isOpen onClose={onClose} title={`Scoring decisions — ${result.playerName}`}>
      <div className="space-y-5">
        <div className="rounded-[3px] border border-vscode-border bg-vscode-bg px-3 py-2 text-[13px]">
          <div className="flex justify-between gap-4">
            <span className="text-vscode-text-muted">Source score</span>
            <span className="tabular-nums text-vscode-text">{result.baseTotalScore.toFixed(1)}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-vscode-text-muted">Projected score</span>
            <span className="font-semibold tabular-nums text-vscode-text">
              {result.classificationCode ?? result.totalScore.toFixed(1)}
            </span>
          </div>
          {result.seriesShotCounts && (
            <p className="mt-2 text-xs text-vscode-text-muted">
              Available series: {result.seriesShotCounts.map((shots, index) => `S${index + 1} (${shots})`).join(', ')}
            </p>
          )}
          {result.placementReviewRequired && (
            <p className="mt-2 border-l-2 border-vscode-warning pl-2 text-xs text-vscode-warning">
              Final placement requires an explicit jury review after this score or classification intervention.
            </p>
          )}
        </div>

        {error && (
          <InlineError as="div" size="13px">
            {error}
          </InlineError>
        )}

        <ScoreCorrectionPanel resultId={result.id} resultScope={resultScope} onChanged={onChanged} />
        <ScoringDecisionForm
          draft={draft}
          aggregateDeductions={result.status !== 'in_progress'}
          busy={saving}
          onChange={change}
          onPolicyChange={(policy) => setDraft((current) => withDeductionPolicy(current, policy, resultScope))}
          onSubmit={(event) => void handleSubmit(event)}
        />

        <ScoringDecisionHistory
          decisions={decisions}
          loading={loading}
          revokeTargetId={revokeTargetId}
          onRevokeTarget={setRevokeTargetId}
          revokeReason={revokeReason}
          onRevokeReasonChange={setRevokeReason}
          revokeDisabled={saving || !revokeReason.trim() || !draft.officialName.trim() || !draft.ruleReference.trim()}
          onRevoke={() => void handleRevoke()}
        />
      </div>
    </Modal>
  );
}
