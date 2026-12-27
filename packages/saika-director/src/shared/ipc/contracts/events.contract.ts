import { AppUpdateStateSchema } from '@sasakiuri/saika-updater';
import { z } from 'zod';
import {
  FiringWindowViolationDtoSchema,
  MqttControlSnapshotSchema,
  ShotObservationEvidenceDtoSchema,
} from './mqtt.contract';
import { defineEventContract, defineEvent, type InferEventPayload } from '@sasakiuri/saika-ipc';
import { ROUND_TYPES } from '@/shared/competitionTypes/CompetitionTypeDefinition';
import { LANE_PHASES } from '@/shared/constants/competition';
import { OperatorAccessStatusSchema } from './operatorAccess.contract';
import { uuidSchema } from './primitives.schema';

// ---------------------------------------------------------------------------
// Shared sub-schemas
// ---------------------------------------------------------------------------

const phaseSchema = z.enum(LANE_PHASES);

/** A Lane's display state; `laneControlUpdated` sends all of it and `laneControlPatched` the changed fields. */
const laneStateSchema = z.object({
  channel: z.number(),
  playerName: z.string().nullable(),
  affiliation: z.string().nullable(),
  participantId: z.string().nullable().optional(),
  relayNumber: z.number().int().positive().optional(),
  phase: phaseSchema,
  remainingTime: z.number(),
  shotNumber: z.number(),
  lastScore: z.number().nullable(),
  lastShotTime: z.number().nullable(),
  seriesScores: z.array(z.number()),
  totalScore: z.number(),
  recentShots: z.array(z.number()),
  matchShots: z.array(z.number()),
  stageIndex: z.number(),
  seriesIndex: z.number(),
  roundType: z.enum(ROUND_TYPES),
  unifiedPhase: z.string(),
  stageName: z.string(),
  stage1Total: z.number(),
  stage2Total: z.number(),
  eliminated: z.boolean(),
  eliminationRank: z.number().nullable(),
});

// ---------------------------------------------------------------------------
// Event schemas (named for type inference)
// ---------------------------------------------------------------------------

const laneConnectedSchema = z.object({ channel: z.number() });

const laneTimerTickSchema = z.object({
  laneId: z.string(),
  remainingTime: z.number(),
  phase: phaseSchema,
});

const laneTimerExpiredSchema = z.object({
  laneId: z.string(),
  phase: phaseSchema,
});

const laneControlUpdatedSchema = laneStateSchema.extend({ laneId: z.string() });

const mqttConnectionErrorSchema = z.object({ message: z.string() });
const mqttControlStateChangedSchema = MqttControlSnapshotSchema;
const firingWindowViolationDetectedSchema = FiringWindowViolationDtoSchema;
const shotObservationEvidenceObservedSchema = ShotObservationEvidenceDtoSchema;
const competitionAnnouncementDueSchema = z.object({
  competitionId: uuidSchema,
  competitionTypeId: z.string().min(1),
  rulePackId: z.string().min(1).optional(),
  phase: z.enum(['PREPARATION', 'MATCH']),
  remainingSeconds: z.number().int().positive(),
  dueAt: z.string().datetime(),
});

const laneControlPatchedSchema = z.object({
  laneId: z.string(),
  seq: z.number(),
  patch: laneStateSchema.partial(),
});

// ---------------------------------------------------------------------------
// Inferred types
// ---------------------------------------------------------------------------

export type LaneState = z.infer<typeof laneStateSchema>;
export type CompetitionAnnouncementDueEvent = z.infer<typeof competitionAnnouncementDueSchema>;

// ---------------------------------------------------------------------------
// Event Contract
// ---------------------------------------------------------------------------

export const eventsContract = defineEventContract('event', {
  resultsBookPublicationChanged: defineEvent(z.object({ championshipId: uuidSchema, bookId: uuidSchema })),
  /** Sent to a window when its operator, the sign-in requirement or the account setup changes, also on expiry. */
  operatorSessionChanged: defineEvent(OperatorAccessStatusSchema),
  appUpdateStateChanged: defineEvent(AppUpdateStateSchema),
  laneConnected: defineEvent(laneConnectedSchema),
  mqttConnectionError: defineEvent(mqttConnectionErrorSchema),
  mqttControlStateChanged: defineEvent(mqttControlStateChangedSchema),
  firingWindowViolationDetected: defineEvent(firingWindowViolationDetectedSchema),
  shotObservationEvidenceObserved: defineEvent(shotObservationEvidenceObservedSchema),
  competitionAnnouncementDue: defineEvent(competitionAnnouncementDueSchema),
  laneTimerTick: defineEvent(laneTimerTickSchema),
  laneTimerExpired: defineEvent(laneTimerExpiredSchema),
  laneControlUpdated: defineEvent(laneControlUpdatedSchema),
  laneControlPatched: defineEvent(laneControlPatchedSchema),
  /** Boards refresh their authorized read when Lane fields change. No score or athlete data is broadcast with it. */
  boardLanesChanged: defineEvent(z.object({ fields: z.array(z.string()).nullable() })),
});

/** Payload of each renderer event, by event name. */
export type IpcEvents = {
  [K in keyof (typeof eventsContract)['events']]: InferEventPayload<(typeof eventsContract)['events'][K]>;
};
