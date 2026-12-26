// SPDX-License-Identifier: Apache-2.0
import { FinalControlPanel } from '../final-control';
import { FinalOperationPanel } from '../final-operations';
import { FinalRecoveryPanel } from '../final-recoveries';
import { MixedTeamFinalControlPanel } from '../mixed-team-final-control';
import { MixedTeamTimeoutPanel } from '../mixed-team-timeouts';
import { Card } from '../shared/common/Card';

import type { CompetitionCommands } from './useCompetitionCommands';
import type { CompetitionSelection } from './useCompetitionSelection';

export function CompetitionFinalPanels({
  selection,
  resultContext,
  baseControlsDisabled,
}: {
  selection: Pick<CompetitionSelection, 'activeCompetition' | 'competitionLanes'>;
  resultContext: CompetitionCommands['resultContext'];
  baseControlsDisabled: boolean;
}) {
  const { activeCompetition, competitionLanes } = selection;
  if (activeCompetition?.roundName !== 'Final') return null;
  const { competitionId, competitionTypeId, phase } = activeCompetition;
  const mixed = activeCompetition.competitionUnit === 'MIXED_TEAM';
  const common = {
    competitionId,
    competitionTypeId,
    lanes: competitionLanes,
    eventId: resultContext?.eventId,
    disabled: baseControlsDisabled,
  };
  const disabled = baseControlsDisabled || phase !== 'MATCH';
  const Control = mixed ? MixedTeamFinalControlPanel : FinalControlPanel;
  return (
    <div className="space-y-4" key={competitionId}>
      <Card>
        <FinalOperationPanel
          {...common}
          competitorUnit={activeCompetition.competitionUnit ?? 'INDIVIDUAL'}
          phase={phase}
        />
      </Card>
      <Card>
        <FinalRecoveryPanel {...common} phase={phase} />
      </Card>
      <Card>
        <Control {...common} disabled={disabled} />
      </Card>
      {mixed && (
        <Card>
          <MixedTeamTimeoutPanel competitionId={competitionId} lanes={competitionLanes} disabled={disabled} />
        </Card>
      )}
    </div>
  );
}
