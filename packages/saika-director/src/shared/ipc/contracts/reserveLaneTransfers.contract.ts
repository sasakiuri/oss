// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

import {
  ReserveLaneTransferBundleSchema,
  ReserveLaneTransferRequestSchema,
} from '@sasakiuri/saika-protocol/ReserveLaneTransfer';

import {
  command,
  commandDataResponseSchema,
  CommandResponseSchema,
  defineContract,
  query,
  queryResponseSchema,
} from '@sasakiuri/saika-ipc';
import { uuidSchema, sha256HexSchema } from './primitives.schema';

export const reserveTransferGrantSchema = z.object({
  id: uuidSchema,
  transferId: uuidSchema,
  remainingSeconds: z.number().int().positive().max(86400),
  unlimitedSightingShots: z.boolean(),
  officialName: z.string().trim().min(1).max(200),
  statement: z.string().trim().min(1).max(2000),
});
export type ReserveTransferGrant = z.infer<typeof reserveTransferGrantSchema>;

const workspace = z.array(
  z.object({
    request: ReserveLaneTransferRequestSchema,
    bundle: ReserveLaneTransferBundleSchema.pick({ digest: true, summary: true }).nullable(),
    operations: z.array(z.string()),
    // Absent before authorization, null when the recorded authorization cannot be used.
    recordedGrant: reserveTransferGrantSchema.nullish(),
  }),
);
export type ReserveTransferWorkspaceDto = z.infer<typeof workspace>;
export const reserveLaneTransfersContract = defineContract('reserveLaneTransfers', {
  workspace: query(z.object({ competitionId: uuidSchema }), queryResponseSchema(workspace)),
  prepare: command(ReserveLaneTransferRequestSchema, commandDataResponseSchema(ReserveLaneTransferBundleSchema)),
  complete: command(
    z.object({ id: uuidSchema, expectedDigest: sha256HexSchema, confirmed: z.literal(true) }),
    commandDataResponseSchema(ReserveLaneTransferBundleSchema),
  ),
  cancel: command(
    z.object({ id: uuidSchema, officialName: z.string().trim().min(1), statement: z.string().trim().min(1) }),
    CommandResponseSchema,
  ),
  resume: command(reserveTransferGrantSchema, CommandResponseSchema),
  resumeMatch: command(z.object({ id: uuidSchema }), CommandResponseSchema),
});
