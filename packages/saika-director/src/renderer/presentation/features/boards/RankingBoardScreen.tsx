import { RankingTable } from './components/RankingTable';
import { useRankingBoardLanes } from './useBoardLanes';
import { useAuthoritativeRangeClock } from './useAuthoritativeRangeClock';
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';
import { SpectatorClockDisplay } from './components/SpectatorClockDisplay';
import { RangeClockDisplay } from './components/RangeClockDisplay';

function DirectorClock({ competitionId }: { competitionId?: string }) {
  const rangeClock = useAuthoritativeRangeClock(competitionId);
  return <RangeClockDisplay clock={rangeClock} compact />;
}

export function RankingBoardScreen({ config }: { config?: BoardWindowConfig }) {
  const { rankings, loading, isCompetitionActive } = useRankingBoardLanes();

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen bg-vscode-bg">
        <div className="text-vscode-dimmed text-lg">Loading...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-vscode-bg p-4 flex flex-col">
      {/* Header */}
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-bold text-vscode-text">Ranking Board</h1>
        {config?.spectatorRunId ? (
          <SpectatorClockDisplay runId={config.spectatorRunId} />
        ) : (
          <DirectorClock competitionId={config?.competitionId} />
        )}
        <span className="text-vscode-dimmed text-base">{rankings.length} athletes</span>
      </div>

      {/* Ranking Table */}
      <div className="flex-1 overflow-auto">
        <RankingTable rankings={rankings} showAverage={isCompetitionActive} />
      </div>
    </div>
  );
}
