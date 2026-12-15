import { z } from 'zod';
import {
  MalfunctionFiringEvidenceSchema,
  MalfunctionFiringRequestSchema,
} from '@sasakiuri/saika-protocol/MalfunctionFiring';
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { uuidSchema } from './primitives.schema';

const intent = z.object({
  readinessConfirmed: z.literal(true),
  id: uuidSchema,
  caseId: uuidSchema,
  authorizationId: uuidSchema,
  laneId: uuidSchema,
  loadAt: z.string().datetime(),
});
const record = z.object({
  intent,
  request: MalfunctionFiringRequestSchema,
  evidence: MalfunctionFiringEvidenceSchema.nullable(),
});
export type FinalFiringRecordDto = z.infer<typeof record>;
export const finalRecoveryFiringContract = defineContract('finalRecoveryFiring', {
  list: query(z.object({ caseId: uuidSchema }), queryResponseSchema(z.array(record))),
  start: command(intent, commandDataResponseSchema(record)),
  read: command(z.object({ id: uuidSchema }), commandDataResponseSchema(record)),
  cancel: command(
    z.object({ id: uuidSchema, reason: z.string().trim().min(1).max(500) }),
    commandDataResponseSchema(record),
  ),
});
