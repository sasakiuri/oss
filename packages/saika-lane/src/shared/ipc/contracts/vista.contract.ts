// SPDX-License-Identifier: Apache-2.0
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { z } from 'zod';

export const LaneVistaStatusSchema = z.object({
  enabled: z.boolean(),
  sourceId: z.string(),
  secret: z.string(),
  endpoints: z.array(z.string()),
  error: z.string().nullable(),
});
export const vistaContract = defineContract('vista', {
  getStatus: query(queryResponseSchema(LaneVistaStatusSchema)),
  resetPairing: command(z.object({}), commandDataResponseSchema(LaneVistaStatusSchema)),
  setEnabled: command(z.object({ enabled: z.boolean() }), commandDataResponseSchema(LaneVistaStatusSchema)),
});
export type LaneVistaStatus = z.infer<typeof LaneVistaStatusSchema>;
