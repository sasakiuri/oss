import { useMemo, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { finalControlService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type {
  DirectorLaneSnapshotDto,
  FinalControlDecisionDto,
  FinalControlLaneSnapshotDto,
} from '@/shared/ipc/contracts';

import { laneName } from '../shared/lanes/laneLabels';

type FinalResolution = 'CLEAR_LOWEST' | 'COUNTBACK' | 'FINAL_START_NUMBER' | 'SHOOT_OFF' | 'JURY_DECISION';

/** What the official entered for a checkpoint command. */
export interface FinalControlEntry {
  readonly officialName: string;
  readonly statement: string;
}

const noDecisions: readonly FinalControlDecisionDto[] = [];

/**
 * Owns the Final checkpoints of one competition: the lane snapshots, the decision ledger with the assessment, the
 * selected finalist and resolution, and the commands. One busy flag and one error cover the commands; a query clears
 * the error. A change of the lane snapshots requests the assessment again and keeps the data meanwhile.
 */
export function useFinalControl(
  competitionId: string,
  competitionTypeId: string,
  eventId: string | undefined,
  lanes: readonly DirectorLaneSnapshotDto[],
) {
  const [selectedLaneId, setSelectedLaneId] = useState('');
  const [resolution, setResolution] = useState<FinalResolution>('CLEAR_LOWEST');
  const { busy: saving, error, setError, run } = useAsyncAction();

  const laneSnapshots = useMemo<FinalControlLaneSnapshotDto[]>(
    () =>
      lanes.map((lane) => ({
        laneId: lane.laneId,
        athleteName: lane.assignment?.athlete?.name || laneName(lane),
        ...(lane.assignment?.athlete?.startNumber ? { finalStartNumber: lane.assignment.athlete.startNumber } : {}),
        totalShotCount: lane.score?.competitionId === competitionId ? lane.score.totalShotCount : 0,
        totalScoreX10: lane.score?.competitionId === competitionId ? lane.score.totalScoreX10 : 0,
        finished: lane.competitionState?.competitionId === competitionId && lane.competitionState.phase === 'FINISHED',
        ...(lane.score?.competitionId === competitionId
          ? {
              scoreBreakdown: lane.score.stages.map((stage) => ({
                stageIndex: stage.stageIndex,
                series: stage.series.map((series) => ({
                  seriesIndex: series.seriesIndex,
                  shotsX10: [...series.shots],
                  seriesTotalX10: series.seriesTotalX10,
                })),
              })),
            }
          : {}),
      })),
    [competitionId, lanes],
  );
  const laneSnapshotKey = JSON.stringify(laneSnapshots);
  const input = useMemo(
    () => ({ competitionId, competitionTypeId, participantCount: laneSnapshots.length, lanes: laneSnapshots }),
    [competitionId, competitionTypeId, laneSnapshotKey],
  );

  const checkpoint = useScopedQuery(competitionId, {
    fetch: async () => {
      const [listResponse, assessmentResponse] = await Promise.all([
        finalControlService.list({ competitionId }),
        finalControlService.assess(input),
      ]);
      return { decisions: unwrap(listResponse), assessment: unwrap(assessmentResponse) };
    },
    setError,
    refreshSignal: input,
    onData: ({ assessment: assessed }) => {
      const candidate = assessed.candidateLaneIds[0] ?? '';
      setSelectedLaneId((current) => (assessed.candidateLaneIds.includes(current) ? current : candidate));
      setResolution(
        assessed.resolutionRequirement === 'COUNTBACK' || assessed.resolutionRequirement === 'FINAL_START_NUMBER'
          ? assessed.resolutionRequirement
          : assessed.status === 'TIE'
            ? 'SHOOT_OFF'
            : 'CLEAR_LOWEST',
      );
    },
  });
  const assessment = checkpoint.data?.assessment ?? null;
  const decisions = checkpoint.data?.decisions ?? noDecisions;
  const pendingDecision =
    [...decisions].reverse().find((decision) => !decision.voided && !decision.commandCompleted) ?? null;
  const canDecide = assessment?.status === 'READY' || assessment?.status === 'TIE';

  /**
   * Records the checkpoint decision unless one is pending, then retires its finalist. `onSaved` runs before the
   * reload. Resolves `true` when the command succeeded.
   */
  const retire = ({ officialName, statement }: FinalControlEntry, onSaved: () => void) =>
    run(async () => {
      try {
        let decision = pendingDecision;
        if (!decision) {
          if (!canDecide || !selectedLaneId) throw new Error('No Final checkpoint is ready');
          const recorded = await finalControlService.recordDecision({
            ...input,
            ...(eventId ? { eventId } : {}),
            selectedLaneId,
            resolution,
            ...(statement.trim() ? { resolutionStatement: statement.trim() } : {}),
            officialName: officialName.trim(),
          });
          decision = unwrap(recorded);
        }
        unwrap(await finalControlService.retire({ decisionId: decision.id, officialName: officialName.trim() }));
        onSaved();
        await checkpoint.reload();
      } catch (caught) {
        // The retirement may be recorded although a later step failed; show the reloaded state with the error.
        await checkpoint.reload();
        throw caught;
      }
    });

  /**
   * Voids the pending decision with the note as its reason; needs a pending decision, a note and an official.
   * `onSaved` runs before the reload. Resolves `true` when the command succeeded.
   */
  const voidPending = async ({ officialName, statement }: FinalControlEntry, onSaved: () => void) => {
    if (!pendingDecision || !statement.trim() || !officialName.trim()) return false;
    return run(async () => {
      const response = await finalControlService.voidDecision({
        decisionId: pendingDecision.id,
        reason: statement.trim(),
        officialName: officialName.trim(),
      });
      unwrap(response);
      onSaved();
      await checkpoint.reload();
    });
  };

  return {
    laneSnapshots,
    assessment,
    decisions,
    pendingDecision,
    canDecide,
    selectedLaneId,
    selectLane: setSelectedLaneId,
    resolution,
    setResolution,
    loading: checkpoint.loading,
    saving,
    error,
    load: checkpoint.reload,
    commands: { retire, voidPending },
  };
}
