// SPDX-License-Identifier: Apache-2.0
import type * as v3 from '@sasakiuri/saika-protocol/v3';
import { z } from 'zod';
import { participantEntryStatusSchema, PARTICIPANT_GENDERS } from './championship.contract';
import { readsWire, wireValues } from './wire.schema';
import { uuidSchema, sha256HexSchema as digest, sha256DigestSchema as paperDigest } from './primitives.schema';

const text = z.string().trim().min(1);
export const teamRosterTarget = z.object({ eventId: uuidSchema, teamId: text });
const member = z.object({
  participantId: text,
  playerName: z.string(),
  familyName: z.string(),
  teamName: z.string().nullable(),
  nationCode: z.string().nullable(),
  gender: z.enum(PARTICIPANT_GENDERS),
  entryStatus: participantEntryStatusSchema,
});
const teamRosterBasis = teamRosterTarget.extend({
  revision: z.number().int().positive(),
  source: z.enum(['FIRST_TEAM_RESULT', 'MIGRATED_ROSTER', 'APPROVED_ROSTER']),
  sourceResultId: z.string().nullable(),
  approval: z
    .object({
      workspaceId: uuidSchema,
      caseId: uuidSchema,
      decisionId: uuidSchema,
      decisionDigest: paperDigest,
      requestId: uuidSchema,
    })
    .optional(),
  filed: z.array(member),
  proposed: z.array(member),
  resultSources: z.array(z.object({ participantId: text, resultId: z.string(), filedTeamId: z.string().nullable() })),
});
export const rosterRequestPreview = z.object({ basis: teamRosterBasis, digest });
export const rosterRequestInput = teamRosterTarget.extend({
  id: uuidSchema,
  expectedDigest: digest,
  applicant: text.max(200),
  receivedBy: text.max(200),
  receivedAt: z.string().datetime(),
  reason: text.max(2000),
  deadlineAt: z.string().datetime().nullable(),
  ruleReference: text.max(500).nullable(),
  authorityReference: text.max(500).nullable(),
});
export const filedRosterRequest = z.object({
  request: rosterRequestInput,
  basis: teamRosterBasis,
  recordedAt: z.string().datetime(),
});
export type TeamRosterTarget = z.infer<typeof teamRosterTarget>;
export type TeamRosterBasis = z.infer<typeof teamRosterBasis>;
export type RosterRequestInput = z.infer<typeof rosterRequestInput>;
export type FiledRosterRequest = z.infer<typeof filedRosterRequest>;

const version = z.string().regex(/^[1-9][0-9]{0,18}$/);
/** The ruling Saika Node returns when an approved roster change is filed. */
export const filedRosterRuling = readsWire<v3.FiledRosterRulingReceipt>()(
  z.object({
    workspaceId: uuidSchema,
    meetId: uuidSchema,
    caseId: uuidSchema,
    requestId: uuidSchema,
    decisionId: uuidSchema,
    eventId: uuidSchema,
    teamId: text,
    decisionDigest: paperDigest,
    decisionRevision: version,
    documentDigest: paperDigest,
    baseRevision: version,
    resultingRevision: version,
    disposition: z.enum(
      wireValues<v3.RosterChangeDisposition>()(['APPROVE_PROSPECTIVE_CHANGE', 'DENY_CHANGE', 'RETURN_FOR_REVIEW']),
    ),
    state: z.enum(wireValues<v3.FiledRosterRulingReceipt['state']>()(['CURRENT', 'SUPERSEDED', 'REVIEW_REQUIRED'])),
    recordedAt: z.string().datetime(),
  }),
);
export type FiledRosterRuling = z.infer<typeof filedRosterRuling>;

/** Whether a ruling is the current, confirmed approval of a prospective roster change. */
export const isCurrentProspectiveApproval = (ruling: Pick<FiledRosterRuling, 'state' | 'disposition'>) =>
  ruling.state === 'CURRENT' && ruling.disposition === 'APPROVE_PROSPECTIVE_CHANGE';
