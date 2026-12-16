import { useState } from 'react';
import { RefreshCw, UsersRound } from 'lucide-react';
import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';
import { Button } from '../shared/common/Button';
import { blockInputClass } from '@/renderer/presentation/features/shared/common/formClasses';
import { InlineError } from '../shared/common/InlineError';

import { useMixedTeamFinalControl } from './useMixedTeamFinalControl';

interface Props {
  competitionId: string;
  competitionTypeId: string;
  eventId?: string;
  lanes: readonly DirectorLaneSnapshotDto[];
  disabled?: boolean;
}

export function MixedTeamFinalControlPanel({
  competitionId,
  competitionTypeId,
  eventId,
  lanes,
  disabled = false,
}: Props) {
  const {
    teams,
    assessment,
    decisions,
    pending,
    canDecide,
    selectedTeamId,
    selectTeam,
    resolution,
    setResolution,
    saving,
    error,
    load,
    commands,
  } = useMixedTeamFinalControl(competitionId, competitionTypeId, eventId, lanes);
  const [officialName, setOfficialName] = useState('');
  const [statement, setStatement] = useState('');

  const execute = () => commands.retire({ officialName, statement }, () => setStatement(''));

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <UsersRound size={17} />
            <h2 className="text-sm font-semibold text-vscode-text">Mixed Team Final checkpoints</h2>
          </div>
          <p className="mt-1 text-xs text-vscode-text-muted">
            ISSF 6.18: combined team scores; eliminations after shots 18, 21 and 24.
          </p>
        </div>
        <Button size="sm" variant="secondary" disabled={saving} onClick={() => void load()}>
          <RefreshCw size={13} /> Refresh
        </Button>
      </header>
      {error && <InlineError>{error}</InlineError>}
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
              <th className="py-1 pr-3">Team</th>
              <th className="py-1 pr-3">Members</th>
              <th className="py-1 pr-3">Shots</th>
              <th className="py-1">Combined</th>
            </tr>
          </thead>
          <tbody>
            {teams.map((team) => (
              <tr
                key={team.teamId}
                className={assessment?.candidateTeamIds.includes(team.teamId) ? 'bg-vscode-warning/10' : ''}
              >
                <td className="py-1 pr-3 font-medium">{team.teamName}</td>
                <td className="py-1 pr-3">
                  {team.members
                    .map((member) => `${member.gender} ${member.athleteName}${member.finished ? ' (retired)' : ''}`)
                    .join(' / ')}
                </td>
                <td className="py-1 pr-3 tabular-nums">
                  {team.members.map((member) => member.totalShotCount).join('/')}
                </td>
                <td className="py-1 tabular-nums">
                  {(team.members.reduce((sum, member) => sum + member.totalScoreX10, 0) / 10).toFixed(1)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(canDecide || pending) && (
        <div className="grid gap-3 border-t border-vscode-border pt-3 md:grid-cols-2">
          <label className="text-xs text-vscode-text-muted">
            Official name
            <input
              className={blockInputClass}
              value={officialName}
              onChange={(event) => setOfficialName(event.target.value)}
            />
          </label>
          {!pending && (
            <label className="text-xs text-vscode-text-muted">
              Selected team
              <select
                className={blockInputClass}
                value={selectedTeamId}
                onChange={(event) => selectTeam(event.target.value)}
              >
                {assessment?.candidateTeamIds.map((teamId) => (
                  <option key={teamId} value={teamId}>
                    {teams.find((team) => team.teamId === teamId)?.teamName ?? teamId}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!pending && assessment?.status === 'TIE' && (
            <label className="text-xs text-vscode-text-muted">
              Tie resolution
              <select
                className={blockInputClass}
                value={resolution}
                onChange={(event) => setResolution(event.target.value as 'SHOOT_OFF' | 'JURY_DECISION')}
              >
                <option value="SHOOT_OFF">Team shoot-off</option>
                <option value="JURY_DECISION">Jury decision</option>
              </select>
            </label>
          )}
          <label className="text-xs text-vscode-text-muted md:col-span-2">
            {pending ? 'Retry note' : assessment?.status === 'TIE' ? 'Shoot-off / Jury resolution' : 'Optional note'}
            <textarea
              className={`${blockInputClass} min-h-16`}
              value={statement}
              onChange={(event) => setStatement(event.target.value)}
            />
          </label>
          <Button
            disabled={
              disabled ||
              saving ||
              !officialName.trim() ||
              (!pending && assessment?.status === 'TIE' && !statement.trim())
            }
            onClick={() => void execute()}
          >
            {pending ? `Retry ${pending.selectedTeamId}` : `Record and retire rank ${assessment?.expectedRank}`}
          </Button>
        </div>
      )}
      {decisions.length > 0 && (
        <p className="text-xs text-vscode-text-muted">
          Audit: {decisions.filter((decision) => decision.commandCompleted).length}/{decisions.length} team checkpoint
          commands complete.
        </p>
      )}
    </div>
  );
}
