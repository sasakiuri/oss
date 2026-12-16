// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
  AdvanceStageToken,
  EndStageToken,
  FinishCompetitionToken,
  SetAthleteTargetModeToken,
  StartCompetitionToken,
  StartNextSeriesToken,
  StartStageToken,
} from '@/main/modules/competition';
import { ConnectToTargetToken, DisconnectFromTargetToken } from '@/main/modules/connection';
import { OpenPrintWindowToken } from '@/main/modules/report';
import { ReserveTransferCommandGuard } from '@/main/modules/reserve-lane-transfer/infra/ReserveTransferCommandGuard';
import { RecordShotToken, ResetSessionToken, SwitchModeToken } from '@/main/modules/session';
import { CommandBus, type CommandToken } from '@/main/shared-infra/cqrs/CommandBus';

const competitionId = 'competition-1';
const sessionId = 'session-1';

/** Every command token with an input the Lane sends it, and whether a pending transfer holds it. */
const COMMANDS: readonly [token: { readonly name: string }, input: object, held: boolean][] = [
  [StartCompetitionToken, { competitionTypeId: 'BR60S' }, true],
  [StartCompetitionToken, { competitionTypeId: 'BR60S', competitionId }, true],
  [StartStageToken, { competitionId }, true],
  [StartNextSeriesToken, { competitionId }, true],
  [AdvanceStageToken, { competitionId }, true],
  [EndStageToken, { competitionId }, true],
  [FinishCompetitionToken, { competitionId }, true],
  [SetAthleteTargetModeToken, { competitionId, stageIndex: 0, seriesIndex: 0, mode: 'MATCH' }, true],
  [RecordShotToken, { sessionId, impactPoint: null, timestamp: new Date() }, true],
  [SwitchModeToken, { sessionId, mode: 'MATCH' }, true],
  [ResetSessionToken, { sessionId }, true],
  // Printing reads the session; decision #15 lets it run during a transfer.
  [OpenPrintWindowToken, { sessionId }, false],
  [ConnectToTargetToken, { portName: 'COM1', manufacturer: 'KOHTO' }, false],
  [DisconnectFromTargetToken, { connectionId: 'connection-1' }, false],
];

function busWith(pending: boolean): { bus: CommandBus; handled: string[] } {
  const bus = new CommandBus();
  const handled: string[] = [];
  bus.use(new ReserveTransferCommandGuard(() => pending));
  for (const name of new Set(COMMANDS.map(([token]) => token.name))) {
    bus.register({ name } as CommandToken<unknown, void>, async () => {
      handled.push(name);
    });
  }
  return { bus, handled };
}

const named = (held: boolean) =>
  COMMANDS.filter((command) => command[2] === held).map(([token, input]) => [token.name, input] as const);

describe('ReserveTransferCommandGuard', () => {
  it.each(named(true))('holds %s with %j while a transfer is pending', async (name, input) => {
    const { bus, handled } = busWith(true);
    await expect(bus.execute({ name } as CommandToken<object, void>, input)).rejects.toThrow(
      'Complete or cancel the pending reserve transfer before changing competition state',
    );
    expect(handled).toEqual([]);
  });

  it.each(named(false))('runs %s with %j while a transfer is pending', async (name, input) => {
    const { bus, handled } = busWith(true);
    await expect(bus.execute({ name } as CommandToken<object, void>, input)).resolves.toBeUndefined();
    expect(handled).toEqual([name]);
  });

  it('runs every command when no transfer is pending', async () => {
    const { bus, handled } = busWith(false);
    for (const [token, input] of COMMANDS) {
      await bus.execute({ name: token.name } as CommandToken<object, void>, input);
    }
    expect(handled).toEqual(COMMANDS.map(([token]) => token.name));
  });
});
