// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { BackupCaptureReadinessPanel } from '../backup-capture-readiness/BackupCaptureReadinessPanel';
import { EstInspectionStartPanel } from '../est-championship-inspections/EstInspectionStartPanel';
import { OperationalProfilePanel } from '../operational-profiles/OperationalProfilePanel';
import { ProductionOperationsPanel } from '../production-operations';
import { RelayAthleteLifecyclePanel, RelayReadinessPanel } from '../relay-readiness';
import { Card } from '../shared/common/Card';

import type { CompetitionCommands } from './useCompetitionCommands';
import type { CompetitionSelection } from './useCompetitionSelection';
import { firingPointName, firingPointOptionLabel, laneName } from '../shared/lanes/laneLabels';

export function CompetitionStartPanels({
  selection,
  resultContext,
  compact,
}: {
  selection: Pick<CompetitionSelection, 'activeCompetition' | 'competitionLanes'>;
  resultContext: CompetitionCommands['resultContext'];
  compact: boolean;
}) {
  const { activeCompetition, competitionLanes } = selection;
  const [operationalSettingsRevision, setOperationalSettingsRevision] = useState(0);
  if (!activeCompetition) return null;
  const laneOptions = competitionLanes.map((lane) => ({ laneId: lane.laneId, label: firingPointOptionLabel(lane) }));
  return (
    <details
      key={`checks:${activeCompetition.competitionId}`}
      className="operation-section"
      open={!compact && activeCompetition.phase === 'NOT_STARTED'}
    >
      <summary>Start checks & attendance</summary>
      {activeCompetition.phase !== 'MATCH_COMPLETE' && (
        <Card>
          <ProductionOperationsPanel
            key={activeCompetition.competitionId}
            competitionId={activeCompetition.competitionId}
            competitionTypeId={activeCompetition.competitionTypeId}
            roundName={activeCompetition.roundName}
            phase={activeCompetition.phase}
          />
        </Card>
      )}

      <Card>
        <RelayAthleteLifecyclePanel
          key={`athlete-lifecycle:${activeCompetition.competitionId}`}
          competitionId={activeCompetition.competitionId}
          relayNumber={resultContext?.relayNumber ?? 1}
          preferredPhase={activeCompetition.phase === 'MATCH_COMPLETE' ? 'POST_RELAY' : 'PRE_RELAY'}
          athletes={competitionLanes.flatMap((lane) => {
            const athlete = lane.assignment?.athlete;
            if (!athlete) return [];
            return [
              {
                laneId: lane.laneId,
                laneLabel: firingPointName(lane),
                athleteId: athlete.id,
                athleteName: athlete.name,
                athleteStartNumber: athlete.startNumber,
              },
            ];
          })}
        />
      </Card>

      {activeCompetition.phase === 'NOT_STARTED' && (
        <Card>
          <OperationalProfilePanel
            key={activeCompetition.competitionId}
            competitionId={activeCompetition.competitionId}
            onApplied={() => setOperationalSettingsRevision((value) => value + 1)}
          />
        </Card>
      )}

      {activeCompetition.phase !== 'MATCH_COMPLETE' && (
        <Card>
          <RelayReadinessPanel
            key={`${activeCompetition.competitionId}:${activeCompetition.phase}`}
            refreshSignal={operationalSettingsRevision}
            competitionId={activeCompetition.competitionId}
            relayNumber={resultContext?.relayNumber ?? 1}
            phase={
              activeCompetition.phase === 'NOT_STARTED' || activeCompetition.phase === 'SIGHTING' ? 'SIGHTING' : 'MATCH'
            }
            lanes={laneOptions}
          />
        </Card>
      )}

      {activeCompetition.phase !== 'MATCH_COMPLETE' && (
        <Card>
          <EstInspectionStartPanel
            key={`inspection:${activeCompetition.competitionId}`}
            refreshSignal={operationalSettingsRevision}
            competitionId={activeCompetition.competitionId}
            lanes={competitionLanes.map((lane) => ({
              laneId: lane.laneId,
              label: laneName(lane),
            }))}
          />
        </Card>
      )}

      {activeCompetition.phase !== 'MATCH_COMPLETE' && (
        <Card>
          <BackupCaptureReadinessPanel
            key={`backup:${activeCompetition.competitionId}`}
            refreshSignal={operationalSettingsRevision}
            competitionId={activeCompetition.competitionId}
          />
        </Card>
      )}
    </details>
  );
}
