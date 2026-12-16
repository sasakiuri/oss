// SPDX-License-Identifier: MIT
import {
  AdvanceStageToken,
  EndStageToken,
  FinishCompetitionToken,
  RecordShotToken,
  ResetSessionToken,
  SetAthleteTargetModeToken,
  StartCompetitionToken,
  StartNextSeriesToken,
  StartStageToken,
  SwitchModeToken,
} from '@/main/composition/tokens';
import type { CommandMiddleware } from '@/main/shared-infra/cqrs/CommandBus';

/**
 * The commands that change the competition or session a pending transfer has captured or staged. Reading them, such
 * as printing a score sheet, stays available.
 */
const HELD_DURING_TRANSFER: ReadonlySet<string> = new Set(
  [
    StartCompetitionToken,
    StartStageToken,
    StartNextSeriesToken,
    AdvanceStageToken,
    EndStageToken,
    FinishCompetitionToken,
    SetAthleteTargetModeToken,
    RecordShotToken,
    SwitchModeToken,
    ResetSessionToken,
  ].map((token) => token.name),
);

/** Preserve a staged or partially applied snapshot across local and remote commands. */
export class ReserveTransferCommandGuard implements CommandMiddleware {
  constructor(private readonly pending: () => boolean) {}
  async execute<R>(name: string, _command: unknown, next: () => Promise<R>): Promise<R> {
    if (HELD_DURING_TRANSFER.has(name) && this.pending())
      throw new Error('Complete or cancel the pending reserve transfer before changing competition state');
    return next();
  }
}
