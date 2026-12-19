// SPDX-License-Identifier: MIT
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

const grant = z.object({
  id: uuidSchema,
  transferId: uuidSchema,
  remainingSeconds: z.number().int().positive().max(86400),
  unlimitedSightingShots: z.boolean(),
  officialName: z.string().trim().min(1).max(200),
  statement: z.string().trim().min(1).max(2000),
});
export type ReserveTransferGrant = z.infer<typeof grant>;

const workspace = z.array(
  z.object({
    request: ReserveLaneTransferRequestSchema,
    bundle: ReserveLaneTransferBundleSchema.pick({ digest: true, summary: true }).nullable(),
    operations: z.array(z.string()),
    // Keep historical details opaque until the operator attempts the resume command.
    recordedGrant: z.unknown(),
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
  resume: command(grant, CommandResponseSchema),
  resumeMatch: command(z.object({ id: uuidSchema }), CommandResponseSchema),
});
