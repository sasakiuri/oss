import { z } from 'zod';
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { uuidSchema, sha256HexSchema } from './primitives.schema';

const file = z.object({
  id: uuidSchema,
  caseId: uuidSchema,
  evidenceId: uuidSchema,
  fileName: z.string().min(1),
  sha256: sha256HexSchema,
  sizeBytes: z.number().int().nonnegative(),
  importedBy: z.string().min(1),
  importedAt: z.string().datetime(),
  statement: z.string().min(1),
});
export type EvidenceFileDto = z.infer<typeof file>;
export const evidenceFilesContract = defineContract('evidenceFiles', {
  list: query(z.object({ evidenceId: uuidSchema }), queryResponseSchema(z.array(file))),
  importFile: command(
    z.object({
      id: uuidSchema,
      caseId: uuidSchema,
      evidenceId: uuidSchema,
      importedBy: z.string().trim().min(1).max(200),
      statement: z.string().trim().min(1).max(2000),
    }),
    commandDataResponseSchema(file.nullable()),
  ),
  exportFile: command(z.object({ id: uuidSchema }), commandDataResponseSchema(z.object({ saved: z.boolean() }))),
});
