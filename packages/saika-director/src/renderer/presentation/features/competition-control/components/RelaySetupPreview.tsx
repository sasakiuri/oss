// SPDX-License-Identifier: Apache-2.0
import type { MqttControlSnapshotDto, ParticipantDto } from '@/shared/ipc/contracts';
import type { PendingRelay } from '../useChampionshipAssignment';

import { Button } from '../../shared/common/Button';
import { reviewLocalRelay, type LocalRelay } from '../localRelayPlanning';

export interface RelaySetupOptions {
  snapshot: MqttControlSnapshotDto;
  pending: PendingRelay | null;
  competitionId: string | null;
  busy: boolean;
  prepare: (relay: LocalRelay) => Promise<void>;
}

export function RelaySetupPreview({
  relay,
  participants,
  setup,
}: {
  relay: LocalRelay;
  participants: ParticipantDto[];
  setup: RelaySetupOptions;
}) {
  const { pending, busy, snapshot, prepare } = setup;
  const { issues, joinLaneIds, assignments } = reviewLocalRelay(relay, participants, snapshot);
  const { plan } = relay;
  if (
    pending &&
    (pending.championshipId !== relay.championshipId ||
      pending.eventId !== relay.eventId ||
      pending.relayNumber !== plan.relayNumber)
  )
    issues.push(`Select the original event and relay ${pending.relayNumber} to resume this setup.`);

  return (
    <section aria-label="Relay setup" className="mt-3 space-y-3 text-[13px]">
      <p className="text-vscode-text-muted">
        Check these saved assignments against the range. Only the listed Lanes will join.
      </p>
      <div className="max-h-56 overflow-auto">
        <table className="w-full text-left">
          <thead className="sticky top-0 bg-vscode-sidebar text-xs text-vscode-text-muted">
            <tr>
              <th className="p-2">Point</th>
              <th>Lane</th>
              <th>Athlete</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {plan.assignments.map(({ firingPointNumber, laneAlias, laneId, athlete }) => (
              <tr key={firingPointNumber} className="border-b border-vscode-border">
                <td className="p-2 font-mono">{firingPointNumber}</td>
                <td>{laneAlias || laneId.slice(0, 8)}</td>
                <td>{athlete.name}</td>
                <td>
                  {joinLaneIds.includes(laneId)
                    ? 'Join & assign'
                    : assignments.some((row) => row.laneId === laneId)
                      ? 'Assign'
                      : 'Assigned'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {issues.length > 0 && (
        <ul role="status" className="text-vscode-warning">
          {issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
      <Button disabled={busy || issues.length > 0} onClick={() => void prepare(relay)}>
        {pending ? 'Retry relay setup' : 'Prepare relay'}
      </Button>
    </section>
  );
}
