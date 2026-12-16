import { z } from 'zod';
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { uuidSchema } from './primitives.schema';

const operatorPermissionSchema = z.enum(['ADMIN', 'OPERATE', 'OFFICIATE', 'EQUIPMENT']);
const operatorOfficialRoleSchema = z.enum([
  'JURY_MEMBER',
  'EQUIPMENT_CONTROL_JURY',
  'ANTI_DOPING_AUTHORITY',
  'RTS_JURY',
]);
const name = z.string().trim().min(1).max(150);
const account = z.object({
  id: uuidSchema,
  name,
  permissions: z.array(operatorPermissionSchema),
  officialRoles: z.array(operatorOfficialRoleSchema),
  disabled: z.boolean(),
});
/** A window's operator access: whether sign-in is required, and its signed-in operator until the session expires. */
export const OperatorAccessStatusSchema = z.object({
  enabled: z.boolean(),
  setupRequired: z.boolean(),
  actor: account.nullable(),
  expiresAt: z.iso.datetime().nullable(),
});
export const saveOperatorAccountSchema = z.object({
  id: uuidSchema.nullable(),
  name,
  permissions: z.array(operatorPermissionSchema).max(4),
  officialRoles: z.array(operatorOfficialRoleSchema).max(4),
  disabled: z.boolean(),
  password: z.string().min(10).max(200).nullable(),
});
const audit = z.object({
  id: uuidSchema,
  actorId: uuidSchema.nullable(),
  actorName: z.string().nullable(),
  operation: z.string(),
  outcome: z.enum(['ACCEPTED', 'RETURNED', 'THREW', 'DENIED']),
  recordedAt: z.iso.datetime(),
});
export type OperatorAccount = z.infer<typeof account>;
export type OperatorAccessStatus = z.infer<typeof OperatorAccessStatusSchema>;
export type OperatorAuditEntry = z.infer<typeof audit>;
export type OperatorPermission = z.infer<typeof operatorPermissionSchema>;
export const operatorAccessContract = defineContract('operatorAccess', {
  getSigningAccounts: query(z.void(), queryResponseSchema(z.array(z.object({ id: uuidSchema, name })))),
  status: query(z.void(), queryResponseSchema(OperatorAccessStatusSchema)),
  signIn: command(
    z.object({ name, password: z.string().min(1).max(200) }),
    commandDataResponseSchema(OperatorAccessStatusSchema),
  ),
  signOut: command(z.void(), commandDataResponseSchema(OperatorAccessStatusSchema)),
  setEnabled: command(z.object({ enabled: z.boolean() }), commandDataResponseSchema(OperatorAccessStatusSchema)),
  saveAccount: command(saveOperatorAccountSchema, commandDataResponseSchema(OperatorAccessStatusSchema)),
  getAdministration: query(
    z.void(),
    queryResponseSchema(z.object({ accounts: z.array(account), audit: z.array(audit) })),
  ),
});
