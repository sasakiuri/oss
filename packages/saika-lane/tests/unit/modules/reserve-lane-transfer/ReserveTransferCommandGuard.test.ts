// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import {
  AdvanceStageToken,
  EndStageToken,
  FinishCompetitionToken,
  SetAthleteTargetModeToken,
  StartCompetitionToken,
  StartNextSeriesToken,
  StartStageToken,
} from '@/main/modules/competition';
import { ConnectSavedTargetToken, ConnectToTargetToken, DisconnectFromTargetToken } from '@/main/modules/connection';
import { OpenPrintWindowToken } from '@/main/modules/report';
import { ReserveTransferCommandGuard } from '@/main/modules/reserve-lane-transfer/infra/ReserveTransferCommandGuard';
import { RecordShotToken, ResetSessionToken, SwitchModeToken } from '@/main/modules/session';
import { CommandBus, defineCommand, type CommandToken } from '@/main/shared-infra/cqrs/CommandBus';

const competitionId = 'competition-1';
const sessionId = 'session-1';

/** Every command token with an input the Lane sends it, and whether a pending transfer holds it. */
const COMMANDS: readonly [token: CommandToken<object, unknown>, input: object, held: boolean][] = [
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
  [ConnectSavedTargetToken, { portName: 'COM1', manufacturer: 'KOHTO' }, false],
  [DisconnectFromTargetToken, { connectionId: 'connection-1' }, false],
];

function busWith(pending: boolean) {
  const bus = new CommandBus();
  const handled: string[] = [];
  const check = vi.fn(() => pending);
  bus.use(new ReserveTransferCommandGuard(check));
  for (const token of new Set(COMMANDS.map(([token]) => token))) {
    bus.register(token, async () => {
      handled.push(token.name);
    });
  }
  return { bus, handled, check };
}
const commands = (held: boolean) =>
  COMMANDS.filter((command) => command[2] === held).map(([token, input]) => ({ name: token.name, token, input }));
describe('ReserveTransferCommandGuard', () => {
  it.each(commands(true))('holds $name with $input while a transfer is pending', async ({ token, input }) => {
    const { bus, handled } = busWith(true);
    await expect(bus.execute(token, input)).rejects.toThrow(
      'Complete or cancel the pending reserve transfer before changing competition state',
    );
    expect(handled).toEqual([]);
  });
  it.each(commands(false))('runs $name with $input while a transfer is pending', async ({ token, input }) => {
    const { bus, handled, check } = busWith(true);
    await expect(bus.execute(token, input)).resolves.toBeUndefined();
    expect(handled).toEqual([token.name]);
    expect(check).not.toHaveBeenCalled();
  });
  it('uses the registered effects even for a caller with a different token of the same name', async () => {
    const { bus, handled } = busWith(true);
    const alias = defineCommand<{ competitionId: string }>(StartStageToken.name, { changesRun: false });
    await expect(bus.execute(alias, { competitionId })).rejects.toThrow('pending reserve transfer');
    expect(handled).toEqual([]);
  });
  it('runs every command when no transfer is pending', async () => {
    const { bus, handled } = busWith(false);
    for (const [token, input] of COMMANDS) {
      await bus.execute(token, input);
    }
    expect(handled).toEqual(COMMANDS.map(([token]) => token.name));
  });
});
