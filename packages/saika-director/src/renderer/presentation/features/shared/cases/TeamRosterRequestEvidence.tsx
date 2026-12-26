// SPDX-License-Identifier: Apache-2.0
import type { TeamRosterBasis } from '@/shared/ipc/contracts/teamRosterRequest.schema';

export function TeamRosterRequestEvidence({ basis }: { basis: TeamRosterBasis }) {
  return (
    <div className="space-y-2 text-xs">
      {[
        { label: `Filed roster · revision ${basis.revision}`, members: basis.filed },
        { label: 'Proposed roster', members: basis.proposed },
      ].map(({ label, members }) => (
        <div key={label}>
          <p className="font-semibold">{label}</p>
          {members.length === 0 ? (
            <p>No members</p>
          ) : (
            <ul>
              {members.map((m) => (
                <li key={m.participantId}>
                  {m.playerName} · {m.teamName ?? basis.teamId} · {m.nationCode ?? 'No nation code'} · {m.gender} ·{' '}
                  {m.entryStatus} <span className="break-all text-vscode-dimmed">({m.participantId})</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
      {basis.resultSources.length > 0 && (
        <details>
          <summary className="cursor-pointer">
            Filed individual result references ({basis.resultSources.length})
          </summary>
          <ul>
            {basis.resultSources.map((source) => (
              <li key={source.participantId} className="break-all">
                {source.participantId} · {source.resultId} · {source.filedTeamId ?? 'No filed team'}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
