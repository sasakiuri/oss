// SPDX-License-Identifier: Apache-2.0
import { randomBytes, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';

import { VistaCatalogSchema, VistaIdentitySchema } from '@sasakiuri/saika-protocol/Vista';
import { isVistaEndpoint } from '@sasakiuri/saika-protocol/vista-node';
import { z } from 'zod';

import { PairingSecretSchema, ScreenConfigSchema, type SubjectRef } from '../shared/model';

const Endpoint = z
  .string()
  .url()
  .refine((value) => isVistaEndpoint(new URL(value)), 'Use a Vista HTTP endpoint without a path, credentials or query');
const Connection = z.object({ id: z.string().min(1), endpoint: Endpoint, secret: PairingSecretSchema });
const uniqueIds = (items: readonly { id: string }[]) => new Set(items.map((item) => item.id)).size === items.length;
const Screens = z.array(ScreenConfigSchema).refine(uniqueIds, 'Duplicate screen ID');
const Source = Connection.extend({ catalog: VistaCatalogSchema }).refine(
  ({ id, catalog }) => id === catalog.identity.sourceId && catalog.identity.kind !== 'display',
  'The catalog must belong to the paired Lane or Director source',
);
const SourceIdentity = VistaIdentitySchema.refine(
  (identity) => identity.kind !== 'display',
  'Expected Lane or Director',
);

export const DocumentSchema = z.object({
  version: z.literal(1),
  id: z.string().min(1),
  name: z.string().min(1),
  secret: PairingSecretSchema,
  port: z.number().int().nonnegative().max(65535),
  generation: z.number().int().nonnegative().safe(),
  controller: z.object({ id: z.string().min(1), generation: z.number().int().nonnegative().safe() }).nullable(),
  releasing: z.boolean(),
  // Startup restores these windows directly, without applying the normal
  // one-screen-per-monitor check. A disconnected monitor is still reserved.
  screens: Screens.refine(
    (screens) => new Set(screens.map((screen) => screen.monitorId)).size === screens.length,
    'Duplicate monitor assignment',
  ),
  sources: z.array(Source).refine(uniqueIds, 'Duplicate source ID'),
  sourceIdentities: z
    .array(SourceIdentity)
    .refine(
      (identities) => new Set(identities.map((identity) => identity.sourceId)).size === identities.length,
      'Duplicate saved source identity',
    ),
  // Pending requests can target a busy monitor until the operator resolves the conflict.
  peers: z.array(Connection.extend({ desired: Screens })).refine(uniqueIds, 'Duplicate display PC ID'),
  // Keep each saved value intact. DisplayState validates subjects independently.
  snapshots: z.array(z.unknown()),
  loginStart: z.boolean(),
});
export type Document = z.infer<typeof DocumentSchema>;
const newSecret = (): string => randomBytes(32).toString('base64url');
export const newDocument = (): Document => ({
  version: 1,
  id: randomUUID(),
  name: hostname(),
  secret: newSecret(),
  port: 0,
  generation: 0,
  controller: null,
  releasing: false,
  screens: [],
  sources: [],
  sourceIdentities: [],
  peers: [],
  snapshots: [],
  loginStart: false,
});
/** Revokes the controller. The new pairing secret also invalidates the previous pairing. */
export const withoutController = (document: Document): Document => ({
  ...document,
  controller: null,
  releasing: false,
  secret: newSecret(),
});
export const snapshotKey = (subject: SubjectRef): string => JSON.stringify([subject.sourceId, subject.subjectId]);
export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'Vista could not complete the operation';
export { Endpoint };
