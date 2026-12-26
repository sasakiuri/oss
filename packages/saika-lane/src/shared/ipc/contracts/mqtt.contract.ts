// SPDX-License-Identifier: Apache-2.0
import {
  command,
  commandDataResponseSchema,
  CommandResponseSchema,
  defineContract,
  query,
  queryResponseSchema,
} from '@sasakiuri/saika-ipc';
import {
  EstComplaintIssueSchema,
  EstComplaintSignalContextSchema,
  EstComplaintSignalPayloadSchema,
} from '@sasakiuri/saika-protocol/EstComplaintSignal';
import { QualificationMalfunctionSignalPayloadSchema } from '@sasakiuri/saika-protocol/QualificationMalfunctionSignal';
import { RangeOfficerRequestPayloadSchema } from '@sasakiuri/saika-protocol/RangeOfficerRequest';
import { z } from 'zod';

import {
  MQTT_URL_PATTERN,
  MQTT_USERINFO_PATTERN,
  MqttBrokerUrlSchema,
  MqttConnectionStatusSchema,
} from '../schemas/common';

import { AppSettingsInputSchema, AppSettingsSchema } from './settings.contract';

// ============================================================
// Shared schemas
// ============================================================

/** The saved MQTT section with its Lane ID. A save must name `enabled` and `brokerUrl`; the rest fall back. */
const MqttSettingsSchema = AppSettingsSchema.shape.mqtt.extend(
  AppSettingsInputSchema.shape.mqtt.pick({ enabled: true, brokerUrl: true }).shape,
);

const MqttStatusSchema = z.object({
  error: z.string().optional(),
  status: MqttConnectionStatusSchema,
  brokerUrl: MqttBrokerUrlSchema.optional(),
  laneId: z.string().optional(),
});

export const DirectorMembershipDtoSchema = z.object({
  competitionId: z.string().min(1).nullable(),
  revision: z.number().int().nonnegative(),
});

export const LaneSafetyStateDtoSchema = z.object({
  status: z.enum(['STOPPED', 'CLEAR', 'STOP_REQUEST_UNRECORDED']),
  safetyStopId: z.string().uuid().nullable(),
  reason: z.string().nullable(),
  stoppedBy: z.string().nullable(),
  stoppedAt: z.string().datetime().nullable(),
  timerSnapshot: z
    .object({
      competitionId: z.string(),
      remainingSeconds: z.number().int().nonnegative(),
      totalSeconds: z.number().int().nonnegative(),
      frozenAt: z.string().datetime(),
    })
    .nullable(),
  clearedBy: z.string().nullable(),
  clearanceReason: z.string().nullable(),
  clearedAt: z.string().datetime().nullable(),
});

// ============================================================
// Command input schemas
// ============================================================

const ConnectMqttInputSchema = z.object({
  brokerUrl: z
    .string()
    .regex(MQTT_URL_PATTERN)
    .refine((v) => !MQTT_USERINFO_PATTERN.test(v), {
      message: 'Broker URL must not contain credentials (username:password@)',
    }),
  laneAlias: z.string().optional(),
  autoConnect: z.boolean().optional(),
});

export const INCIDENT_MESSAGE_LIMIT = 500;
const IncidentMessageSchema = z.string().trim().max(INCIDENT_MESSAGE_LIMIT).optional();

const RequestRangeOfficerInputSchema = z.object({
  category: RangeOfficerRequestPayloadSchema.shape.category.unwrap(),
  message: IncidentMessageSchema,
});

const ClearRangeOfficerRequestInputSchema = z.object({ requestId: z.string().uuid() });

const DeclareQualificationMalfunctionInputSchema = z.object({
  message: IncidentMessageSchema,
});

const ClearQualificationMalfunctionSignalInputSchema = z.object({ signalId: z.string().uuid() });

const DeclareEstComplaintInputSchema = z.object({
  issue: EstComplaintIssueSchema,
  message: IncidentMessageSchema,
});

const ClearEstComplaintSignalInputSchema = z.object({ signalId: z.string().uuid() });

// ============================================================
// Contract definition
// ============================================================

export const mqttContract = defineContract('mqtt', {
  connectMqtt: command(ConnectMqttInputSchema, CommandResponseSchema),
  disconnectMqtt: command(CommandResponseSchema),
  getMqttStatus: query(queryResponseSchema(MqttStatusSchema)),
  getDirectorMembership: query(queryResponseSchema(DirectorMembershipDtoSchema)),
  getSafetyState: query(queryResponseSchema(LaneSafetyStateDtoSchema)),
  getRangeOfficerRequest: query(queryResponseSchema(RangeOfficerRequestPayloadSchema)),
  requestRangeOfficer: command(
    RequestRangeOfficerInputSchema,
    commandDataResponseSchema(RangeOfficerRequestPayloadSchema),
  ),
  clearRangeOfficerRequest: command(
    ClearRangeOfficerRequestInputSchema,
    commandDataResponseSchema(RangeOfficerRequestPayloadSchema),
  ),
  getQualificationMalfunctionSignal: query(queryResponseSchema(QualificationMalfunctionSignalPayloadSchema)),
  declareQualificationMalfunction: command(
    DeclareQualificationMalfunctionInputSchema,
    commandDataResponseSchema(QualificationMalfunctionSignalPayloadSchema),
  ),
  clearQualificationMalfunctionSignal: command(
    ClearQualificationMalfunctionSignalInputSchema,
    commandDataResponseSchema(QualificationMalfunctionSignalPayloadSchema),
  ),
  getEstComplaintSignal: query(queryResponseSchema(EstComplaintSignalPayloadSchema)),
  getEstComplaintContext: query(queryResponseSchema(EstComplaintSignalContextSchema)),
  declareEstComplaint: command(
    DeclareEstComplaintInputSchema,
    commandDataResponseSchema(EstComplaintSignalPayloadSchema),
  ),
  clearEstComplaintSignal: command(
    ClearEstComplaintSignalInputSchema,
    commandDataResponseSchema(EstComplaintSignalPayloadSchema),
  ),
  saveMqttSettings: command(MqttSettingsSchema, CommandResponseSchema),
  getMqttSettings: query(queryResponseSchema(MqttSettingsSchema)),
});

// ============================================================
// Exported inferred types
// ============================================================

export type MqttSettings = z.infer<typeof MqttSettingsSchema>;
export type MqttStatus = z.infer<typeof MqttStatusSchema>;
export type LaneSafetyStateDto = z.infer<typeof LaneSafetyStateDtoSchema>;
export type ConnectMqttInput = z.infer<typeof ConnectMqttInputSchema>;
export type RequestRangeOfficerInput = z.infer<typeof RequestRangeOfficerInputSchema>;
export type ClearRangeOfficerRequestInput = z.infer<typeof ClearRangeOfficerRequestInputSchema>;
export type RangeOfficerRequestDto = z.infer<typeof RangeOfficerRequestPayloadSchema>;
export type DeclareQualificationMalfunctionInput = z.infer<typeof DeclareQualificationMalfunctionInputSchema>;
export type ClearQualificationMalfunctionSignalInput = z.infer<typeof ClearQualificationMalfunctionSignalInputSchema>;
export type QualificationMalfunctionSignalDto = z.infer<typeof QualificationMalfunctionSignalPayloadSchema>;
export type DeclareEstComplaintInput = z.infer<typeof DeclareEstComplaintInputSchema>;
export type ClearEstComplaintSignalInput = z.infer<typeof ClearEstComplaintSignalInputSchema>;
export type EstComplaintSignalDto = z.infer<typeof EstComplaintSignalPayloadSchema>;
export type EstComplaintContextDto = z.infer<typeof EstComplaintSignalContextSchema>;

export type DirectorMembershipDto = z.infer<typeof DirectorMembershipDtoSchema>;
