import { z } from 'zod';

import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { PARTICIPANT_ENTRY_STATUSES } from './championship.contract';
import { uuidSchema as uuid } from './primitives.schema';

export const ATHLETE_IDENTITY_LINK_BASES = ['ISSF_ID', 'MANUAL'] as const;

export const ATHLETE_IDENTITY_LINK_ENTRY_TYPES = ['LINKED', 'UNLINKED'] as const;

export const SANCTION_DECISION_TYPES = ['IMPOSED', 'REVOKED'] as const;

export const SANCTION_AUTHORIZATION_MODES = ['MANUAL_ATTESTATION', 'AUTHENTICATED_SESSION'] as const;

export const SANCTION_OFFICIAL_ROLES = ['JURY_MEMBER', 'EQUIPMENT_CONTROL_JURY', 'ANTI_DOPING_AUTHORITY'] as const;

export const SANCTION_AUTHORITY_BASES = ['JURY_MAJORITY', 'POST_COMPETITION_CHECK', 'ANTI_DOPING_DECISION'] as const;

export const SANCTION_SCOPES = ['EVENT', 'CHAMPIONSHIP'] as const;

export const CLASSIFICATION_CODES = ['DSQ', 'DQB', 'AD_DSQ'] as const;

const linkBasis = z.enum(ATHLETE_IDENTITY_LINK_BASES);
const classificationCode = z.enum(CLASSIFICATION_CODES);
const sanctionScope = z.enum(SANCTION_SCOPES);
const authorityBasis = z.enum(SANCTION_AUTHORITY_BASES);
const officialRole = z.enum(SANCTION_OFFICIAL_ROLES);
const authorizationMode = z.enum(SANCTION_AUTHORIZATION_MODES);
const entryStatus = z.enum(PARTICIPANT_ENTRY_STATUSES);

const championshipScope = z.object({ championshipId: uuid });

const identity = z.object({
  id: uuid,
  championshipId: uuid,
  displayName: z.string(),
  issfId: z.string().nullable(),
  createdBy: z.string(),
  creationStatement: z.string(),
  createdAt: z.string().datetime(),
});

const participantEntry = z.object({
  participantId: uuid,
  eventId: uuid,
  eventName: z.string(),
  championshipId: uuid,
  playerName: z.string(),
  issfId: z.string().nullable(),
  entryStatus,
});

const identityLink = z.object({
  id: uuid,
  athleteIdentityId: uuid,
  participantId: uuid,
  eventIdSnapshot: uuid,
  eventNameSnapshot: z.string(),
  playerNameSnapshot: z.string(),
  issfIdSnapshot: z.string().nullable(),
  entryType: z.enum(ATHLETE_IDENTITY_LINK_ENTRY_TYPES),
  linkBasis,
  statement: z.string(),
  officialName: z.string(),
  recordedAt: z.string().datetime(),
  reversesLinkId: uuid.nullable(),
  correctsLinkId: uuid.nullable().optional(),
});

const sanctionDecision = z.object({
  id: uuid,
  athleteIdentityId: uuid,
  sourceEventId: uuid,
  decisionType: z.enum(SANCTION_DECISION_TYPES),
  classificationCode,
  scope: sanctionScope,
  authorityBasis,
  authorityReference: z.string(),
  officialName: z.string(),
  officialRole,
  officialActorId: z.string().nullable(),
  authorizationMode,
  ruleReference: z.string(),
  incidentReportNumber: z.string().nullable(),
  publicRemark: z.string(),
  internalNote: z.string().nullable(),
  decidedAt: z.string().datetime(),
  recordedAt: z.string().datetime(),
  reversesDecisionId: uuid.nullable(),
});

const workspace = z.object({
  championshipId: uuid,
  identities: z.array(identity),
  participantEntries: z.array(participantEntry),
  linkHistory: z.array(identityLink),
  activeLinks: z.array(identityLink),
  sanctionHistory: z.array(sanctionDecision),
  activeSanctions: z.array(sanctionDecision),
});

const manualAuthorization = z.object({
  authorityBasis,
  authorityReference: z.string().trim().min(1).max(500),
  officialName: z.string().trim().min(1).max(200),
  officialRole,
});

const createIdentity = championshipScope.extend({
  displayName: z.string().trim().min(1).max(300),
  issfId: z.string().trim().min(1).max(100).nullable().optional(),
  participantIds: z.array(uuid).min(1),
  linkBasis,
  statement: z.string().trim().min(1).max(2000),
  officialName: z.string().trim().min(1).max(200),
});

const linkParticipant = z.object({
  correctsLinkId: uuid.optional(),
  athleteIdentityId: uuid,
  participantId: uuid,
  linkBasis,
  statement: z.string().trim().min(1).max(2000),
  officialName: z.string().trim().min(1).max(200),
});

const unlinkParticipant = z.object({
  linkId: uuid,
  statement: z.string().trim().min(1).max(2000),
  officialName: z.string().trim().min(1).max(200),
});

const synchronizeIssfIdentities = championshipScope.extend({
  statement: z.string().trim().min(1).max(2000),
  officialName: z.string().trim().min(1).max(200),
});

const imposeSanction = manualAuthorization.extend({
  athleteIdentityId: uuid,
  sourceEventId: uuid,
  classificationCode,
  scope: sanctionScope,
  ruleReference: z.string().trim().min(1).max(500),
  incidentReportNumber: z.string().trim().min(1).max(200).nullable().optional(),
  publicRemark: z.string().trim().min(1).max(2000),
  internalNote: z.string().trim().min(1).max(5000).nullable().optional(),
  decidedAt: z.string().datetime().optional(),
});

const revokeSanction = manualAuthorization.extend({
  decisionId: uuid,
  ruleReference: z.string().trim().min(1).max(500),
  reason: z.string().trim().min(1).max(2000),
  internalNote: z.string().trim().min(1).max(5000).nullable().optional(),
  decidedAt: z.string().datetime().optional(),
});

const synchronizationResult = z.object({
  workspace,
  identitiesCreated: z.number().int().nonnegative(),
  participantsLinked: z.number().int().nonnegative(),
});

export type AthleteSanctionWorkspaceDto = z.infer<typeof workspace>;
export type AthleteIdentityDto = z.infer<typeof identity>;
export type AthleteIdentityLinkDto = z.infer<typeof identityLink>;
export type AthleteSanctionDecisionDto = z.infer<typeof sanctionDecision>;
export type CreateAthleteIdentityPayload = z.infer<typeof createIdentity>;
export type LinkAthleteParticipantPayload = z.infer<typeof linkParticipant>;
export type UnlinkAthleteParticipantPayload = z.infer<typeof unlinkParticipant>;
export type SynchronizeIssfAthleteIdentitiesPayload = z.infer<typeof synchronizeIssfIdentities>;
export type ImposeAthleteSanctionPayload = z.infer<typeof imposeSanction>;
export type RevokeAthleteSanctionPayload = z.infer<typeof revokeSanction>;

export const athleteSanctionsContract = defineContract('athleteSanctions', {
  getWorkspace: query(championshipScope, queryResponseSchema(workspace)),
  createIdentity: command(createIdentity, commandDataResponseSchema(workspace)),
  linkParticipant: command(linkParticipant, commandDataResponseSchema(workspace)),
  unlinkParticipant: command(unlinkParticipant, commandDataResponseSchema(workspace)),
  synchronizeIssfIdentities: command(synchronizeIssfIdentities, commandDataResponseSchema(synchronizationResult)),
  imposeSanction: command(imposeSanction, commandDataResponseSchema(workspace)),
  revokeSanction: command(revokeSanction, commandDataResponseSchema(workspace)),
});
