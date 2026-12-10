// SPDX-License-Identifier: MIT
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { z } from 'zod';

const StartupStateSchema = z.object({
  status: z.enum(['READY', 'ERROR']),
  error: z.string().nullable(),
  competitionId: z.string().nullable(),
  sessionId: z.string().nullable(),
  currentSeriesStartIndex: z.number().int().nonnegative(),
  canFinish: z.boolean(),
  timingRecoveryRequired: z.boolean().optional(),
  canSetAside: z.boolean().optional(),
  canChooseType: z.boolean().optional(),
});

export const startupContract = defineContract('startup', {
  getStartupState: query(queryResponseSchema(StartupStateSchema), { channel: 'query:getStartupState' }),
  setAsideSavedRun: command(commandDataResponseSchema(StartupStateSchema), { channel: 'command:setAsideSavedRun' }),
  retryStartup: command(commandDataResponseSchema(StartupStateSchema), { channel: 'command:retryStartup' }),
});

export type StartupStateDto = z.infer<typeof StartupStateSchema>;
