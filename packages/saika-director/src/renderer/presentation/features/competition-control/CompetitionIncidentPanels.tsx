// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';
import { EstComplaintInbox } from '../est-complaints';
import { IrregularShotCasesPanel } from '../irregular-shot-cases';
import { QualificationMalfunctionPanel } from '../qualification-malfunctions';
import { RangeInterruptionsPanel } from '../range-interruptions';
import { interruptionLaneOption } from '../range-interruptions/interruptionLaneOptions';
import { ReserveLaneTransferPanel } from '../range-interruptions/ReserveLaneTransferPanel';
import { Card } from '../shared/common/Card';
import { TargetExaminationsPanel } from '../target-examinations';

import type { CompetitionCommands } from './useCompetitionCommands';
import type { CompetitionSelection } from './useCompetitionSelection';
import { firingPointOptionLabel } from '../shared/lanes/laneLabels';
import { estimateRemainingSeconds } from './competitionFormatting';

export function CompetitionIncidentPanels({
  selection,
  commands,
  baseControlsDisabled,
  lanes,
}: {
  selection: Pick<
    CompetitionSelection,
    'activeCompetition' | 'competitionLanes' | 'assignmentLaneId' | 'activeCompetitionDefinition'
  >;
  commands: Pick<CompetitionCommands, 'resultContext' | 'busyAction'>;
  baseControlsDisabled: boolean;
  lanes: DirectorLaneSnapshotDto[];
}) {
  const { activeCompetition, competitionLanes, assignmentLaneId, activeCompetitionDefinition } = selection;
  const { resultContext, busyAction } = commands;
  const [targetExaminationVersion, setTargetExaminationVersion] = useState(0);
  if (!activeCompetition) return null;
  const laneOptions = competitionLanes.map((lane) => ({ laneId: lane.laneId, label: firingPointOptionLabel(lane) }));
  const competitionEstComplaintSignalIds = lanes.flatMap((lane) => {
    const signal = lane.estComplaintSignal;
    return signal?.signalId && signal.context?.competitionId === activeCompetition.competitionId
      ? [signal.signalId]
      : [];
  });

  return (
    <>
      {resultContext?.eventId && (
        <details key={`scoring:${activeCompetition.competitionId}`} className="operation-section">
          <summary>Shot incidents & malfunctions</summary>
          <Card>
            <IrregularShotCasesPanel
              key={`irregular-shots:${activeCompetition.competitionId}:${resultContext.eventId}`}
              eventId={resultContext.eventId}
              competitionId={activeCompetition.competitionId}
              resultScope={activeCompetition.roundName === 'Final' ? 'FINAL' : 'QUALIFICATION'}
              adjudication={activeCompetitionDefinition?.finalSeriesAdjudication}
              lanes={laneOptions}
              disabled={baseControlsDisabled}
            />
          </Card>

          {activeCompetition.roundName !== 'Final' && activeCompetitionDefinition?.qualificationMalfunction && (
            <Card>
              <QualificationMalfunctionPanel
                key={`qualification-malfunctions:${activeCompetition.competitionId}:${resultContext.eventId}`}
                competitionId={activeCompetition.competitionId}
                eventId={resultContext.eventId}
                relayNumber={resultContext.relayNumber}
                lanes={competitionLanes}
                supportsExceptionalMatchParts={
                  activeCompetitionDefinition.qualificationMalfunction.claimLimit?.exceptionalTwoPartMaximumPerPart !==
                  undefined
                }
                disabled={busyAction !== null}
              />
            </Card>
          )}
        </details>
      )}

      <details className="operation-section">
        <summary>Interruptions & lane transfers</summary>
        {activeCompetition.roundName !== 'Final' && (
          <ReserveLaneTransferPanel
            key={`transfer:${activeCompetition.competitionId}`}
            competitionId={activeCompetition.competitionId}
            lanes={laneOptions}
          />
        )}
        <RangeInterruptionsPanel
          key={activeCompetition.competitionId}
          primaryScope={{ scopeType: 'COMPETITION', scopeId: activeCompetition.competitionId }}
          additionalScopes={resultContext ? [{ scopeType: 'EVENT', scopeId: resultContext.eventId }] : []}
          competitionId={
            activeCompetition.phase === 'SIGHTING' || activeCompetition.phase === 'MATCH'
              ? activeCompetition.competitionId
              : undefined
          }
          defaultLaneId={assignmentLaneId}
          defaultPhase={activeCompetition.phase === 'SIGHTING' ? 'SIGHTING' : 'MATCH'}
          defaultRemainingSeconds={estimateRemainingSeconds(activeCompetition.activeTimer)}
          qualificationTimedTargetCompetitionTypeId={
            activeCompetitionDefinition?.timedTarget?.recovery.procedure === 'QUALIFICATION'
              ? activeCompetition.competitionTypeId
              : undefined
          }
          lanes={competitionLanes.map((lane) => interruptionLaneOption(lane, firingPointOptionLabel(lane)))}
        />
      </details>

      <details className="operation-section" open={competitionEstComplaintSignalIds.length > 0}>
        <summary>Target examinations</summary>
        <div className="space-y-5">
          <EstComplaintInbox
            competitionId={activeCompetition.competitionId}
            observedSignalIds={competitionEstComplaintSignalIds}
            relayNumber={resultContext?.relayNumber}
            onCaseOpened={() => setTargetExaminationVersion((version) => version + 1)}
          />
          <div className="border-t border-vscode-border pt-5">
            <TargetExaminationsPanel
              key={activeCompetition.competitionId}
              refreshSignal={targetExaminationVersion}
              primaryScope={{ scopeType: 'COMPETITION', scopeId: activeCompetition.competitionId }}
              additionalScopes={resultContext ? [{ scopeType: 'EVENT', scopeId: resultContext.eventId }] : []}
              defaultLaneId={assignmentLaneId}
              lanes={competitionLanes.map((lane) => ({
                laneId: lane.laneId,
                label: firingPointOptionLabel(lane),
                firingPointNumber: lane.firingPointNumber,
                ...(lane.assignment?.athlete ? { athleteName: lane.assignment.athlete.name } : {}),
              }))}
            />
          </div>
        </div>
      </details>
    </>
  );
}
