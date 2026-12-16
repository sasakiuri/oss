// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { competitionContract } from '@/shared/ipc/contracts/competition.contract';

describe('competitionContract', () => {
  it('has 7 commands and 2 queries', () => {
    const procs = competitionContract.procedures;
    const commands = Object.values(procs).filter((p) => p.kind === 'command');
    const queries = Object.values(procs).filter((p) => p.kind === 'query');

    expect(commands).toHaveLength(7);
    expect(queries).toHaveLength(2);
  });

  it('has the expected channel names configured', () => {
    expect(competitionContract.channels.startCompetition).toBe('command:startCompetition');
    expect(competitionContract.channels.startStage).toBe('command:startStage');
    expect(competitionContract.channels.startNextSeries).toBe('command:startNextSeries');
    expect(competitionContract.channels.endStage).toBe('command:endStage');
    expect(competitionContract.channels.advanceStage).toBe('command:advanceStage');
    expect(competitionContract.channels.finishCompetition).toBe('command:finishCompetition');
    expect(competitionContract.channels.getCompetitionState).toBe('query:getCompetitionState');
    expect(competitionContract.channels.getCompetitionTypes).toBe('query:getCompetitionTypes');
  });

  it('startCompetition input schema accepts valid data', () => {
    const schema = competitionContract.procedures.startCompetition.input;
    const result = schema.safeParse({ competitionTypeId: 'BR60S' });
    expect(result.success).toBe(true);
  });

  it('requires current series coordinates and an explicit supported athlete mode', () => {
    const schema = competitionContract.procedures.setAthleteTargetMode.input;
    expect(schema.safeParse({ competitionId: 'comp-1', stageIndex: 1, seriesIndex: 2, mode: 'SIGHTING' }).success).toBe(
      true,
    );
    expect(schema.safeParse({ competitionId: 'comp-1', mode: 'MATCH' }).success).toBe(false);
    expect(schema.safeParse({ competitionId: 'comp-1', stageIndex: -1, seriesIndex: 2, mode: 'MATCH' }).success).toBe(
      false,
    );
    expect(
      schema.safeParse({ competitionId: 'comp-1', stageIndex: 1, seriesIndex: 2, mode: 'PREPARATION' }).success,
    ).toBe(false);
  });

  it('getCompetitionState input schema accepts valid data', () => {
    const schema = competitionContract.procedures.getCompetitionState.input;
    const result = schema.safeParse({ competitionId: 'comp-1' });
    expect(result.success).toBe(true);
  });

  it.each(['getCompetitionState', 'setAthleteTargetMode'] as const)(
    '%s transports explicit official sighting without inferring it from permissions',
    (procedure) => {
      const dto = {
        id: 'comp-1',
        sessionId: 'session-1',
        phase: 'ACTIVE',
        currentStageIndex: 1,
        currentSeriesIndex: 2,
        seriesShotCount: 0,
        timer: { remainingSeconds: 240, totalSeconds: 600, formattedRemaining: '04:00', isExpired: false },
        currentStageName: 'Match',
        scored: true,
        shotsPerSeries: 10,
        acc: 'DECIMAL',
        interruption: null,
        athleteTargetControl: {
          officialSighting: true,
          sightingAllowed: false,
          matchAllowed: false,
          matchUnavailableReason: null,
          selected: 'MATCH',
          effective: 'SIGHTING',
        },
        effectiveMode: 'SIGHTING',
      };
      const schema = competitionContract.procedures[procedure].output;
      expect(schema.parse({ success: true, data: dto })).toEqual({ success: true, data: dto });
      const withoutFlag = { ...dto.athleteTargetControl, officialSighting: undefined };
      expect(schema.safeParse({ success: true, data: { ...dto, athleteTargetControl: withoutFlag } }).success).toBe(
        false,
      );
    },
  );
});
