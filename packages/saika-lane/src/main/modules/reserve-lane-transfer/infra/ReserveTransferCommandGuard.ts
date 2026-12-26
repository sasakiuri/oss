// SPDX-License-Identifier: Apache-2.0
import type { CommandEffects, CommandMiddleware } from '@/main/shared-infra/cqrs/CommandBus';

/** Preserve a staged or partially applied snapshot across local and remote commands. */
export class ReserveTransferCommandGuard implements CommandMiddleware {
  constructor(private readonly pending: () => boolean) {}
  async execute<R>(_name: string, _command: unknown, next: () => Promise<R>, effects: CommandEffects): Promise<R> {
    if (effects.changesRun && this.pending())
      throw new Error('Complete or cancel the pending reserve transfer before changing competition state');
    return next();
  }
}
