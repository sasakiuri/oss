import { z } from 'zod';
import { ROUND_TYPES } from '@/shared/competitionTypes/CompetitionTypeDefinition';

import {
  defineContract,
  command,
  query,
  CommandResponseSchema,
  commandDataResponseSchema,
  queryResponseSchema,
} from '@sasakiuri/saika-ipc';
import { RulePackIdentitySchema } from '@sasakiuri/saika-protocol/CompetitionState';
import { uuidSchema, sha256HexSchema } from './primitives.schema';

export const PARTICIPANT_ENTRY_STATUSES = ['COMPETING', 'RPO', 'MQS', 'OOC', 'DNS', 'DNF', 'DSQ', 'DQB'] as const;

/** ISSF 6.6.5: the entry statuses of athletes who start and so need a relay and firing point. */
export const STARTING_ENTRY_STATUSES = [
  'COMPETING',
  'RPO',
  'MQS',
  'OOC',
] as const satisfies readonly (typeof PARTICIPANT_ENTRY_STATUSES)[number][];

export function isStartingEntryStatus(status: string): boolean {
  return (STARTING_ENTRY_STATUSES as readonly string[]).includes(status);
}

export const PARTICIPANT_GENDERS = ['M', 'F', 'X', 'UNSPECIFIED'] as const;

// ---------------------------------------------------------------------------
// Shared sub-schemas
// ---------------------------------------------------------------------------

const eventTypeSchema = z.string();
const roundSchema = z.enum(ROUND_TYPES);
const participantGenderSchema = z.enum(PARTICIPANT_GENDERS);
export const participantEntryStatusSchema = z.enum(PARTICIPANT_ENTRY_STATUSES);

// ---------------------------------------------------------------------------
// Input schemas (command payloads)
// ---------------------------------------------------------------------------

const CreateChampionshipPayloadSchema = z.object({
  name: z.string().min(1),
  date: z.string().min(1),
  venue: z.string().min(1),
});

const UpdateChampionshipPayloadSchema = z.object({
  id: uuidSchema,
  name: z.string().min(1).optional(),
  date: z.string().min(1).optional(),
  venue: z.string().min(1).optional(),
});

const DeleteChampionshipPayloadSchema = z.object({
  id: uuidSchema,
});

const CreateEventPayloadSchema = z.object({
  championshipId: uuidSchema,
  name: z.string().min(1),
  eventType: eventTypeSchema,
});

const DeleteEventPayloadSchema = z.object({
  id: uuidSchema,
});

const UpdateEventPayloadSchema = z.object({
  id: uuidSchema,
  name: z.string().min(1),
  eventType: eventTypeSchema,
});

export const participantInputSchema = z.object({
  id: z.string().optional(),
  playerName: z.string(),
  familyName: z.string().optional(),
  affiliation: z.string(),
  logoPath: z.string().optional(),
  startNumber: z.string().trim().min(1).max(50).nullable().optional(),
  issfId: z.string().trim().min(1).max(50).nullable().optional(),
  nationCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2,3}$/)
    .nullable()
    .optional(),
  gender: participantGenderSchema.optional(),
  entryStatus: participantEntryStatusSchema.optional(),
  teamId: z.string().trim().min(1).max(100).nullable().optional(),
  teamName: z.string().trim().min(1).max(200).nullable().optional(),
});

const SaveParticipantsPayloadSchema = z.object({
  eventId: uuidSchema,
  participants: z.array(participantInputSchema),
  participantIdsToDelete: z.array(uuidSchema).optional(),
});

const rosterImportInput = z.union([
  z.object({
    eventId: uuidSchema,
    source: z.object({ base64: z.string().min(1), encoding: z.enum(['auto', 'shift_jis']) }),
  }),
  z.object({ eventId: uuidSchema, csv: z.string().min(1) }),
]);
const rosterImportCommit = rosterImportInput.and(z.object({ digest: sha256HexSchema }));
const rosterReviewRow = z.object({
  externalRowId: z.string(),
  participantId: uuidSchema.nullable(),
  playerName: z.string(),
  action: z.enum(['ADD', 'LINK', 'UPDATE', 'UNCHANGED']),
  changes: z.array(z.object({ field: z.string(), before: z.string().nullable(), after: z.string().nullable() })),
  candidates: z.array(
    z.object({ id: uuidSchema, playerName: z.string(), affiliation: z.string(), externalRowId: z.string().nullable() }),
  ),
});
const rosterPreview = z.object({ digest: z.string(), rows: z.array(rosterReviewRow) });
const rosterHistory = z.object({
  imports: z.array(z.object({ recordedAt: z.string(), rows: z.array(rosterReviewRow) })),
});
export type RosterImportInput = z.infer<typeof rosterImportInput>;
export type RosterImportCommit = z.infer<typeof rosterImportCommit>;
export type RosterReviewRow = z.infer<typeof rosterReviewRow>;
export type RosterPreview = z.infer<typeof rosterPreview>;
export type RosterHistory = z.infer<typeof rosterHistory>;

const SaveFiringPointAssignmentsPayloadSchema = z.object({
  eventId: uuidSchema,
  assignments: z.array(
    z.object({
      relayNumber: z.number().int().positive(),
      firingPointNumber: z.number().int().positive(),
      participantId: uuidSchema,
    }),
  ),
});

const GetChampionshipDetailPayloadSchema = z.object({
  id: uuidSchema,
});

const GetParticipantsPayloadSchema = z.object({
  eventId: uuidSchema,
});

const GetFiringPointAssignmentsPayloadSchema = z.object({
  eventId: uuidSchema,
});

// ---------------------------------------------------------------------------
// Response schemas (matching IpcResponses.ts interfaces)
// ---------------------------------------------------------------------------

const championshipDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  date: z.string(),
  venue: z.string(),
  createdAt: z.string(),
});

const eventDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  eventType: eventTypeSchema,
  round: roundSchema,
  sortOrder: z.number(),
  teamFormat: z.literal('MIXED_PAIR').optional(),
  rulePackIdentity: RulePackIdentitySchema.nullable().optional(),
});

const championshipDetailDtoSchema = championshipDtoSchema.extend({
  events: z.array(eventDtoSchema),
});

const participantDtoSchema = z.object({
  id: z.string(),
  playerName: z.string(),
  familyName: z.string().optional(),
  affiliation: z.string(),
  logoPath: z.string().nullable(),
  sortOrder: z.number(),
  startNumber: z.string().nullable().optional(),
  issfId: z.string().nullable().optional(),
  nationCode: z.string().nullable().optional(),
  gender: participantGenderSchema.optional(),
  entryStatus: participantEntryStatusSchema.optional(),
  teamId: z.string().nullable().optional(),
  teamName: z.string().nullable().optional(),
});

const firingPointAssignmentDtoSchema = z.object({
  id: z.string(),
  relayNumber: z.number(),
  firingPointNumber: z.number(),
  participantId: z.string(),
});

const ChampionshipListResponseSchema = z.object({
  championships: z.array(championshipDtoSchema),
});

const ParticipantListResponseSchema = z.object({
  participants: z.array(participantDtoSchema),
});

const FiringPointAssignmentListResponseSchema = z.object({
  assignments: z.array(firingPointAssignmentDtoSchema),
});

const competitionTypeDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  scoringPrecision: z.number().int().min(0).max(1),
  totalSeries: z.number().int().positive(),
  rulePackId: z.string().nullable(),
});

const CompetitionTypeListResponseSchema = z.object({
  types: z.array(competitionTypeDtoSchema),
});

// ---------------------------------------------------------------------------
// Contract definition
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Inferred types
// ---------------------------------------------------------------------------

// Response DTOs
export type ChampionshipDto = z.infer<typeof championshipDtoSchema>;
export type EventDto = z.infer<typeof eventDtoSchema>;
export type ChampionshipDetailDto = z.infer<typeof championshipDetailDtoSchema>;
export type ParticipantDto = z.infer<typeof participantDtoSchema>;
export type FiringPointAssignmentDto = z.infer<typeof firingPointAssignmentDtoSchema>;
export type ChampionshipListResponse = z.infer<typeof ChampionshipListResponseSchema>;
export type ParticipantListResponse = z.infer<typeof ParticipantListResponseSchema>;
export type FiringPointAssignmentListResponse = z.infer<typeof FiringPointAssignmentListResponseSchema>;
export type CompetitionTypeDto = z.infer<typeof competitionTypeDtoSchema>;
export type CompetitionTypeListResponse = z.infer<typeof CompetitionTypeListResponseSchema>;

// Input payloads
export type CreateChampionshipPayload = z.infer<typeof CreateChampionshipPayloadSchema>;
export type UpdateChampionshipPayload = z.infer<typeof UpdateChampionshipPayloadSchema>;
export type DeleteChampionshipPayload = z.infer<typeof DeleteChampionshipPayloadSchema>;
export type CreateEventPayload = z.infer<typeof CreateEventPayloadSchema>;
export type DeleteEventPayload = z.infer<typeof DeleteEventPayloadSchema>;
export type UpdateEventPayload = z.infer<typeof UpdateEventPayloadSchema>;
export type SaveParticipantsPayload = z.infer<typeof SaveParticipantsPayloadSchema>;
export type SaveFiringPointAssignmentsPayload = z.infer<typeof SaveFiringPointAssignmentsPayloadSchema>;

// ---------------------------------------------------------------------------
// Contract definition
// ---------------------------------------------------------------------------

export const championshipContract = defineContract('championship', {
  // Commands
  create: command(CreateChampionshipPayloadSchema, commandDataResponseSchema(z.string())),
  update: command(UpdateChampionshipPayloadSchema, CommandResponseSchema),
  delete: command(DeleteChampionshipPayloadSchema, CommandResponseSchema),
  createEvent: command(CreateEventPayloadSchema, commandDataResponseSchema(z.string())),
  deleteEvent: command(DeleteEventPayloadSchema, CommandResponseSchema),
  updateEvent: command(UpdateEventPayloadSchema, CommandResponseSchema),
  previewRosterImport: command(rosterImportInput, commandDataResponseSchema(rosterPreview)),
  applyRosterImport: command(rosterImportCommit, CommandResponseSchema),
  getRosterImportHistory: command(GetParticipantsPayloadSchema, commandDataResponseSchema(rosterHistory)),
  saveParticipants: command(SaveParticipantsPayloadSchema, commandDataResponseSchema(ParticipantListResponseSchema)),
  saveFiringPointAssignments: command(
    SaveFiringPointAssignmentsPayloadSchema,
    commandDataResponseSchema(FiringPointAssignmentListResponseSchema),
  ),

  // Queries
  getAll: query(z.void(), queryResponseSchema(ChampionshipListResponseSchema)),
  getDetail: query(GetChampionshipDetailPayloadSchema, queryResponseSchema(z.nullable(championshipDetailDtoSchema))),
  getParticipants: query(GetParticipantsPayloadSchema, queryResponseSchema(ParticipantListResponseSchema)),
  getFiringPointAssignments: query(
    GetFiringPointAssignmentsPayloadSchema,
    queryResponseSchema(FiringPointAssignmentListResponseSchema),
  ),
  getCompetitionTypes: query(z.void(), queryResponseSchema(CompetitionTypeListResponseSchema)),
});
