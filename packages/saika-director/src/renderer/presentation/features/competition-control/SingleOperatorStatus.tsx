// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';

import type { DirectorLaneSnapshotDto, MqttControlSnapshotDto } from '@/shared/ipc/contracts';

import { estimateRemainingSeconds } from './competitionFormatting';
import { activeLaneSignals } from './LaneAttentionSignals';
import type { CompetitionCommands } from './useCompetitionCommands';
import type { CompetitionSelection } from './useCompetitionSelection';

function EstimatedTime({
  timer,
}: {
  timer: NonNullable<MqttControlSnapshotDto['competitions'][number]['activeTimer']>;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(interval);
  }, []);
  const seconds = estimateRemainingSeconds(timer);
  return (
    <span className="font-mono">
      Est. {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

function laneWarning(lane: DirectorLaneSnapshotDto, competitionId: string) {
  if (lane.safetyState?.status === 'STOPPED') return 'STOP';
  if (lane.hardware?.connection.status !== 'connected') return 'Check connection';
  if (lane.competitionState && lane.competitionState.competitionId !== competitionId) return 'Check competition';
  const interruption = lane.competitionState?.interruption;
  if (interruption && interruption.status !== 'RUNNING_MATCH') return 'Interruption';
  return null;
}

interface StatusProps {
  snapshot: MqttControlSnapshotDto;
  selection: Pick<CompetitionSelection, 'activeCompetition' | 'competitionLanes'>;
  context: CompetitionCommands['resultContext'];
}

export function SingleOperatorStatus({ snapshot, selection, context }: StatusProps) {
  const { activeCompetition: competition, competitionLanes } = selection;
  const alerts = Object.values(activeLaneSignals(snapshot.lanes)).reduce((count, group) => count + group.length, 0);
  const unreliable =
    competition &&
    (competition.laneIds.length !== competitionLanes.length ||
      Boolean(competition.pendingJoinLaneIds?.length || competition.pendingSightingLaneIds?.length) ||
      competitionLanes.some((lane) => !lane.competitionState || laneWarning(lane, competition.competitionId)));
  return (
    <>
      <a href="#run-control" className="font-medium text-vscode-accent hover:underline">
        {competition ? competition.competitionTypeId + ' · ' + competition.phase.replaceAll('_', ' ') : 'Relay setup'}
        {context && ' · Relay ' + context.relayNumber}
      </a>
      {!snapshot.connected ? (
        <strong className="text-vscode-error">Disconnected</strong>
      ) : unreliable ? (
        <strong className="text-vscode-warning">Check Lanes</strong>
      ) : (
        competition?.activeTimer && !competition.pendingTimer && <EstimatedTime timer={competition.activeTimer} />
      )}
      {alerts > 0 && (
        <a href="#lane-alerts" className="font-semibold text-vscode-warning underline">
          {alerts} active alert(s)
        </a>
      )}
    </>
  );
}

export function RelayMonitor({ snapshot, selection, context }: StatusProps) {
  const { activeCompetition: competition, competitionLanes } = selection;
  if (!competition) return null;
  const lanes = [...competitionLanes].sort(
    (a, b) => (a.firingPointNumber ?? Infinity) - (b.firingPointNumber ?? Infinity),
  );
  return (
    <section aria-label="Selected Lane status" className="space-y-2 py-3">
      <h3 className="text-sm font-semibold">
        {competition.competitionTypeId} · {context ? 'Relay ' + context.relayNumber : 'Unlinked'} ·{' '}
        {competition.laneIds.length} Lanes
      </h3>
      {!snapshot.connected && (
        <p role="status" className="text-xs text-vscode-warning">
          Disconnected. Showing last known data.
        </p>
      )}
      {lanes.length !== competition.laneIds.length && (
        <p role="status" className="text-xs text-vscode-warning">
          Some Lane reports are missing.
        </p>
      )}
      <div className="max-h-80 overflow-auto">
        <table className="w-full text-left text-[13px]">
          <thead className="sticky top-0 bg-vscode-sidebar text-xs text-vscode-text-muted">
            <tr>
              <th className="p-2">Point</th>
              <th>Athlete</th>
              <th>Status</th>
              <th className="text-right">Shots</th>
              <th className="px-2 text-right">Score</th>
            </tr>
          </thead>
          <tbody>
            {lanes.map((lane) => {
              const pending = competition.pendingJoinLaneIds?.includes(lane.laneId)
                ? 'Join pending'
                : competition.pendingSightingLaneIds?.includes(lane.laneId)
                  ? 'Sighting pending'
                  : null;
              const issue = laneWarning(lane, competition.competitionId) ?? pending;
              const athlete =
                lane.assignment?.competitionId === competition.competitionId ? lane.assignment.athlete : null;
              const score = lane.score?.competitionId === competition.competitionId ? lane.score : null;
              return (
                <tr key={lane.laneId} className="border-b border-vscode-border">
                  <td className="p-2 font-mono">{lane.firingPointNumber ?? lane.laneAlias}</td>
                  <td>{athlete?.name ?? 'Unassigned'}</td>
                  <td className={issue ? 'text-vscode-warning' : 'text-vscode-text-muted'}>
                    {issue ?? lane.competitionState?.phase.replaceAll('_', ' ') ?? 'Awaiting state'}
                  </td>
                  <td className="text-right font-mono">{score?.totalShotCount ?? '—'}</td>
                  <td className="px-2 text-right font-mono">{score ? (score.totalScoreX10 / 10).toFixed(1) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
