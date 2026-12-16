import { useState } from 'react';
import { Medal, RefreshCw } from 'lucide-react';

import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';
import { Button } from '../shared/common/Button';
import { blockInputClass } from '@/renderer/presentation/features/shared/common/formClasses';
import { InlineError } from '../shared/common/InlineError';
import { shortLaneId } from '../shared/lanes/laneLabels';

import { useFinalControl } from './useFinalControl';

interface FinalControlPanelProps {
  competitionId: string;
  competitionTypeId: string;
  eventId?: string;
  lanes: readonly DirectorLaneSnapshotDto[];
  disabled?: boolean;
}

export function FinalControlPanel({
  competitionId,
  competitionTypeId,
  eventId,
  lanes,
  disabled = false,
}: FinalControlPanelProps) {
  const {
    laneSnapshots,
    assessment,
    decisions,
    pendingDecision,
    canDecide,
    selectedLaneId,
    selectLane,
    resolution,
    setResolution,
    loading,
    saving,
    error,
    load,
    commands,
  } = useFinalControl(competitionId, competitionTypeId, eventId, lanes);
  const [officialName, setOfficialName] = useState('');
  const [statement, setStatement] = useState('');
  const clearStatement = () => setStatement('');

  const executeRetirement = () => commands.retire({ officialName, statement }, clearStatement);

  const voidPending = () => commands.voidPending({ officialName, statement }, clearStatement);

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Medal size={17} aria-hidden="true" />
            <h2 className="text-sm font-semibold text-vscode-text">Final placement checkpoints</h2>
          </div>
          <p className="mt-1 text-xs leading-5 text-vscode-text-muted">
            {assessment?.ruleReference ?? 'Competition definition'}. Director records the placing decision; Lane only
            stops the selected finalist.
          </p>
        </div>
        <Button size="sm" variant="secondary" disabled={loading || saving} onClick={() => void load()}>
          <RefreshCw size={13} aria-hidden="true" /> Refresh
        </Button>
      </header>

      {error && <InlineError as="div">{error}</InlineError>}
      {assessment && (
        <div className="border-l-2 border-vscode-accent pl-3 text-xs leading-5">
          <p className="font-semibold text-vscode-text">
            {assessment.status.replaceAll('_', ' ')}
            {assessment.afterShot ? ` · after shot ${assessment.afterShot}` : ''}
            {assessment.expectedRank ? ` · rank ${assessment.expectedRank}` : ''}
          </p>
          <p className="text-vscode-text-muted">{assessment.guidance}</p>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-vscode-text-muted">
            <tr>
              <th className="py-1 pr-3">Lane</th>
              <th className="py-1 pr-3">Athlete</th>
              <th className="py-1 pr-3">Start</th>
              <th className="py-1 pr-3">Shots</th>
              <th className="py-1">Total</th>
            </tr>
          </thead>
          <tbody>
            {laneSnapshots.map((lane) => (
              <tr
                key={lane.laneId}
                className={assessment?.candidateLaneIds.includes(lane.laneId) ? 'bg-vscode-warning/10' : ''}
              >
                <td className="py-1 pr-3 tabular-nums">{shortLaneId(lane.laneId)}</td>
                <td className="py-1 pr-3">
                  {lane.athleteName}
                  {lane.finished ? ' · retired' : ''}
                </td>
                <td className="py-1 pr-3 tabular-nums">{lane.finalStartNumber ?? '—'}</td>
                <td className="py-1 pr-3 tabular-nums">{lane.totalShotCount}</td>
                <td className="py-1 tabular-nums">{(lane.totalScoreX10 / 10).toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(canDecide || pendingDecision) && (
        <div className="grid gap-3 border-t border-vscode-border pt-3 md:grid-cols-2">
          <label className="text-xs text-vscode-text-muted">
            Official name
            <input
              value={officialName}
              onChange={(event) => setOfficialName(event.target.value)}
              className={blockInputClass}
            />
          </label>
          {!pendingDecision && (
            <label className="text-xs text-vscode-text-muted">
              Selected finalist
              <select
                value={selectedLaneId}
                onChange={(event) => selectLane(event.target.value)}
                className={blockInputClass}
              >
                {assessment?.candidateLaneIds.map((laneId) => {
                  const lane = laneSnapshots.find((item) => item.laneId === laneId);
                  return (
                    <option key={laneId} value={laneId}>
                      {lane?.athleteName ?? shortLaneId(laneId)}
                    </option>
                  );
                })}
              </select>
            </label>
          )}
          {!pendingDecision && assessment?.status === 'TIE' && (
            <label className="text-xs text-vscode-text-muted">
              Tie resolution
              <select
                value={resolution}
                onChange={(event) => setResolution(event.target.value as 'SHOOT_OFF' | 'JURY_DECISION')}
                className={blockInputClass}
              >
                <option value="SHOOT_OFF">Shoot-off</option>
                <option value="JURY_DECISION">Jury decision</option>
              </select>
            </label>
          )}
          {!pendingDecision && assessment?.resolutionRequirement === 'COUNTBACK' && (
            <div className="text-xs text-vscode-text-muted">
              Resolution
              <div className={`${blockInputClass} flex items-center`}>ISSF countback</div>
            </div>
          )}
          {!pendingDecision && assessment?.resolutionRequirement === 'FINAL_START_NUMBER' && (
            <div className="text-xs text-vscode-text-muted">
              Resolution
              <div className={`${blockInputClass} flex items-center`}>ISSF Finals Start Number</div>
            </div>
          )}
          <label className="text-xs text-vscode-text-muted md:col-span-2">
            {pendingDecision
              ? 'Retry / void note'
              : assessment?.status === 'TIE'
                ? 'Shoot-off or Jury resolution'
                : 'Optional note'}
            <textarea
              value={statement}
              onChange={(event) => setStatement(event.target.value)}
              className={`${blockInputClass} min-h-16`}
            />
          </label>
          <div className="flex flex-wrap gap-2 md:col-span-2">
            <Button
              disabled={
                disabled ||
                saving ||
                !officialName.trim() ||
                (!pendingDecision && assessment?.status === 'TIE' && !statement.trim())
              }
              onClick={() => void executeRetirement()}
            >
              {pendingDecision
                ? `Retry Lane command for rank ${pendingDecision.rank}`
                : `Record and retire rank ${assessment?.expectedRank}`}
            </Button>
            {pendingDecision && (
              <Button
                variant="secondary"
                disabled={saving || !officialName.trim() || !statement.trim()}
                onClick={() => void voidPending()}
              >
                Void pending decision
              </Button>
            )}
          </div>
        </div>
      )}

      {decisions.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs font-semibold text-vscode-text">
            Checkpoint audit ({decisions.length})
          </summary>
          <ul className="mt-2 space-y-2 text-xs">
            {[...decisions].reverse().map((decision) => (
              <li key={decision.id} className="border-t border-vscode-border pt-2">
                <p className="font-medium text-vscode-text">
                  Rank {decision.rank} after shot {decision.afterShot} · {decision.resolution.replaceAll('_', ' ')}
                </p>
                <p className="text-vscode-text-muted">
                  {shortLaneId(decision.selectedLaneId)} · {decision.officialName} ·{' '}
                  {decision.commandCompleted ? 'Lane completed' : decision.voided ? 'void' : 'command pending'}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
