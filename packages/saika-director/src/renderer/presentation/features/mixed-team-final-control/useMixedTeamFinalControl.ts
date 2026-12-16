import { useMemo, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { mixedTeamFinalControlService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type {
  DirectorLaneSnapshotDto,
  MixedTeamFinalDecisionDto,
  MixedTeamFinalSnapshotDto,
} from '@/shared/ipc/contracts';

import { laneName } from '../shared/lanes/laneLabels';

/** What the official entered for a team retirement. */
export interface MixedTeamRetirementEntry {
  readonly officialName: string;
  readonly statement: string;
}

const noDecisions: readonly MixedTeamFinalDecisionDto[] = [];

/**
 * Owns the Mixed Team Final checkpoints of one competition: the team snapshots, the decision ledger with the
 * assessment, the selected team and resolution, and the retirement command. One busy flag and one error cover the
 * command; a query clears the error. A change of the team snapshots requests the assessment again and keeps the data
 * meanwhile.
 */
export function useMixedTeamFinalControl(
  competitionId: string,
  competitionTypeId: string,
  eventId: string | undefined,
  lanes: readonly DirectorLaneSnapshotDto[],
) {
  const teams = useMemo(() => buildTeams(competitionId, lanes), [competitionId, lanes]);
  const teamKey = JSON.stringify(teams);
  const input = useMemo(
    () => ({ competitionId, competitionTypeId, teams }),
    [competitionId, competitionTypeId, teamKey],
  );
  const [selectedTeamId, setSelectedTeamId] = useState('');
  const [resolution, setResolution] = useState<'CLEAR_LOWEST' | 'SHOOT_OFF' | 'JURY_DECISION'>('CLEAR_LOWEST');
  const { busy: saving, error, setError, run } = useAsyncAction();

  const checkpoint = useScopedQuery(competitionId, {
    fetch: async () => {
      const [listResponse, assessmentResponse] = await Promise.all([
        mixedTeamFinalControlService.list({ competitionId }),
        mixedTeamFinalControlService.assess(input),
      ]);
      return { decisions: unwrap(listResponse), assessment: unwrap(assessmentResponse) };
    },
    setError,
    refreshSignal: input,
    onData: ({ assessment: assessed }) => {
      setSelectedTeamId((current) =>
        assessed.candidateTeamIds.includes(current) ? current : (assessed.candidateTeamIds[0] ?? ''),
      );
      setResolution(assessed.status === 'TIE' ? 'SHOOT_OFF' : 'CLEAR_LOWEST');
    },
  });
  const assessment = checkpoint.data?.assessment ?? null;
  const decisions = checkpoint.data?.decisions ?? noDecisions;
  const pending = [...decisions].reverse().find((decision) => !decision.voided && !decision.commandCompleted) ?? null;
  const canDecide = assessment?.status === 'READY' || assessment?.status === 'TIE';

  /**
   * Records the team checkpoint decision unless one is pending, then retires the team's member Lanes. `onSaved` runs
   * after the reload. A failure reloads before it shows the error. Resolves `true` when the command succeeded.
   */
  const retire = ({ officialName, statement }: MixedTeamRetirementEntry, onSaved: () => void) =>
    run(async () => {
      try {
        let decision = pending;
        if (!decision) {
          if (!canDecide || !selectedTeamId) throw new Error('No Mixed Team checkpoint is ready');
          const recorded = await mixedTeamFinalControlService.recordDecision({
            ...input,
            ...(eventId ? { eventId } : {}),
            selectedTeamId,
            resolution,
            ...(statement.trim() ? { resolutionStatement: statement.trim() } : {}),
            officialName: officialName.trim(),
          });
          decision = unwrap(recorded);
        }
        unwrap(
          await mixedTeamFinalControlService.retire({ decisionId: decision.id, officialName: officialName.trim() }),
        );
        await checkpoint.reload();
        onSaved();
      } catch (caught) {
        await checkpoint.reload();
        throw caught;
      }
    });

  return {
    teams,
    assessment,
    decisions,
    pending,
    canDecide,
    selectedTeamId,
    selectTeam: setSelectedTeamId,
    resolution,
    setResolution,
    saving,
    error,
    load: checkpoint.reload,
    commands: { retire },
  };
}

function buildTeams(competitionId: string, lanes: readonly DirectorLaneSnapshotDto[]): MixedTeamFinalSnapshotDto[] {
  const groups = new Map<string, MixedTeamFinalSnapshotDto>();
  for (const lane of lanes) {
    const athlete = lane.assignment?.competitionId === competitionId ? lane.assignment.athlete : null;
    const teamId = athlete?.teamId || `MISSING:${lane.laneId}`;
    const current = groups.get(teamId) ?? {
      teamId,
      teamName: athlete?.teamName || teamId,
      nationCode: athlete?.nationCode ?? null,
      members: [],
    };
    current.members.push({
      laneId: lane.laneId,
      participantId: athlete?.id ?? lane.laneId,
      athleteName: athlete?.name || laneName(lane),
      gender: athlete?.gender ?? 'UNSPECIFIED',
      totalShotCount: lane.score?.competitionId === competitionId ? lane.score.totalShotCount : 0,
      totalScoreX10: lane.score?.competitionId === competitionId ? lane.score.totalScoreX10 : 0,
      finished: lane.competitionState?.competitionId === competitionId && lane.competitionState.phase === 'FINISHED',
    });
    groups.set(teamId, current);
  }
  return [...groups.values()]
    .map((team) => ({
      ...team,
      members: [...team.members].sort((left, right) => (left.gender === 'F' ? -1 : right.gender === 'F' ? 1 : 0)),
    }))
    .sort((left, right) => left.teamId.localeCompare(right.teamId));
}
