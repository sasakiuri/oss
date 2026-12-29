// SPDX-License-Identifier: Apache-2.0
import {
  VistaCatalogSchema,
  VistaIdentitySchema,
  VistaPairingSecretSchema,
  VistaSnapshotSchema,
  type VistaNode,
} from '@sasakiuri/saika-protocol/Vista';
import { z } from 'zod';

const Id = z.string().min(1).max(256);
/** A pairing secret shown on a source or display PC. */
export const PairingSecretSchema = VistaPairingSecretSchema;
export const SelectionSchema = z.object({
  sourceId: Id,
  subjectId: Id,
  participantIds: z.array(Id),
  follow: z.enum(['lane', 'athlete']),
  label: z.string().max(200),
});
// Keep the schema's order for validation messages. The editor presents focus before ranking.
export const SCREEN_VIEWS = {
  targets: { label: 'Target grid', directorSubject: false, singleSlot: false, order: 0 },
  ranking: { label: 'Ranking', directorSubject: true, singleSlot: false, order: 2 },
  focus: { label: 'Athlete focus', directorSubject: false, singleSlot: true, order: 1 },
  final: { label: 'Final', directorSubject: true, singleSlot: false, order: 3 },
} as const;
const views = Object.keys(SCREEN_VIEWS) as (keyof typeof SCREEN_VIEWS)[];
export const EDITOR_VIEWS = [...views].sort((a, b) => SCREEN_VIEWS[a].order - SCREEN_VIEWS[b].order);

export const ScreenConfigSchema = z.object({
  id: Id,
  monitorId: Id,
  name: z.string().min(1).max(200),
  revision: z.number().int().positive().safe(),
  view: z.enum(views),
  selections: z.array(SelectionSchema),
  standby: z.boolean(),
  slots: z.number().int().positive().max(100),
  autoRotate: z.boolean(),
  pageSeconds: z.number().min(1).max(3600),
  page: z.number().int().nonnegative(),
  zoom: z.number().min(1).max(16),
  shotFilter: z.enum(['all', 'series', 'recent']),
  recentShots: z.number().int().positive().max(1000),
  autoStart: z.boolean(),
});
export type ScreenConfig = z.infer<typeof ScreenConfigSchema>;
export type Selection = z.infer<typeof SelectionSchema>;
export const SnapshotEntrySchema = z.object({
  snapshot: VistaSnapshotSchema,
  state: z.enum(['live', 'saved', 'stale', 'missing', 'unsupported', 'syncing']),
  receivedAt: z.number().finite(),
  error: z.string().nullable(),
});
export type SnapshotEntry = z.infer<typeof SnapshotEntrySchema>;
/** Main shows live data received longer ago than this as stale ("Updates have stopped"). */
export const LIVE_DATA_MAX_AGE_MS = 4000;
/**
 * The windows' own limit for live data, for when main's next state does not arrive. It is a second longer than
 * main's, so that a window does not mark stale what main still reports as live.
 */
export const SHOWN_LIVE_DATA_MAX_AGE_MS = LIVE_DATA_MAX_AGE_MS + 1000;
/** A competition subject of one source, as selected for a screen or received in a snapshot. */
export type SubjectRef = Pick<Selection, 'sourceId' | 'subjectId'>;
export const sameSubject = (a: SubjectRef, b: SubjectRef): boolean =>
  a.sourceId === b.sourceId && a.subjectId === b.subjectId;
/** The entry received for a subject. */
export const findEntry = (entries: SnapshotEntry[], subject: SubjectRef): SnapshotEntry | undefined =>
  entries.find((entry) => sameSubject(entry.snapshot, subject));
const MonitorSchema = z.object({
  id: z.string(),
  name: z.string(),
  width: z.number().positive(),
  height: z.number().positive(),
  primary: z.boolean(),
});
export type Monitor = z.infer<typeof MonitorSchema>;
const ScreenStatusSchema = z.object({
  config: ScreenConfigSchema,
  /** A different configuration at this revision is already on the display PC. */
  conflictingRevision: z.number().int().positive().safe().optional(),
  appliedRevision: z.number().int().nullable(),
  renderedRevision: z.number().int().nullable(),
  renderAlive: z.boolean(),
  monitorAvailable: z.boolean(),
  error: z.string().nullable(),
});
export type ScreenStatus = z.infer<typeof ScreenStatusSchema>;
/** The state a display PC reports to its controller. */
export const NodeStateSchema = z.object({
  identity: VistaIdentitySchema,
  controllerId: z.string().nullable(),
  persistenceError: z.string().nullable(),
  resumableSubjects: z.array(z.object({ sourceId: z.string().min(1), subjectId: z.string().min(1) })),
  monitors: z.array(MonitorSchema),
  screens: z.array(ScreenStatusSchema),
});
export type NodeState = z.infer<typeof NodeStateSchema>;
const SourceViewSchema = z.object({
  id: z.string(),
  endpoint: z.string(),
  catalog: VistaCatalogSchema,
  state: z.enum(['connected', 'offline', 'connecting']),
  error: z.string().nullable(),
});
export type SourceView = z.infer<typeof SourceViewSchema>;
const PeerViewSchema = z.object({
  id: z.string(),
  endpoint: z.string(),
  node: NodeStateSchema.nullable(),
  error: z.string().nullable(),
});
export type PeerView = z.infer<typeof PeerViewSchema>;
/** What the operator window shows. */
export const AppStateSchema = z.object({
  local: NodeStateSchema,
  controllerRelease: z.enum(['pending', 'failed']).nullable(),
  endpoints: z.array(z.string()),
  pairingSecret: z.string(),
  sources: z.array(SourceViewSchema),
  peers: z.array(PeerViewSchema),
  snapshots: z.array(SnapshotEntrySchema),
  error: z.string().nullable(),
  loginStart: z.boolean(),
});
export type AppState = z.infer<typeof AppStateSchema>;
/** What an audience window shows. */
export const AudienceStateSchema = z.object({
  config: ScreenConfigSchema,
  entries: z.array(SnapshotEntrySchema),
  identifyUntil: z.number(),
});
export type AudienceState = z.infer<typeof AudienceStateSchema>;
/** A device found by discovery. */
export const VistaNodeSchema = z.object({
  identity: VistaIdentitySchema,
  endpoint: z.string(),
}) satisfies z.ZodType<VistaNode>;
export const CommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('inspectSubject'), sourceId: Id, subjectId: Id }),
  z.object({ type: z.literal('connectSource'), endpoint: z.string().url(), secret: PairingSecretSchema }),
  z.object({ type: z.literal('removeSource'), id: Id }),
  z.object({ type: z.literal('connectPeer'), endpoint: z.string().url(), secret: PairingSecretSchema }),
  z.object({ type: z.literal('removePeer'), id: Id }),
  z.object({ type: z.literal('apply'), nodeId: Id, config: ScreenConfigSchema }),
  z.object({ type: z.literal('identify'), nodeId: Id, screenId: Id }),
  z.object({ type: z.literal('openScreen'), screenId: Id }),
  z.object({ type: z.literal('closeScreen'), screenId: Id }),
  z.object({ type: z.literal('removeScreen'), nodeId: Id, screenId: Id }),
  z.object({ type: z.literal('revokeController') }),
  z.object({ type: z.literal('setLoginStart'), enabled: z.boolean() }),
]);
export type Command = z.infer<typeof CommandSchema>;
