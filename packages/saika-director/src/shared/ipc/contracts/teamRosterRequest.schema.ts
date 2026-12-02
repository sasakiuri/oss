// SPDX-License-Identifier: MIT
import { z } from 'zod';
import { participantEntryStatusSchema } from './championship.contract';

const text = z.string().trim().min(1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const teamRosterTarget = z.object({ eventId: z.string().uuid(), teamId: text });
const member = z.object({
  participantId: text,
  playerName: z.string(),
  familyName: z.string(),
  teamName: z.string().nullable(),
  nationCode: z.string().nullable(),
  gender: z.enum(['F', 'M', 'X', 'UNSPECIFIED']),
  entryStatus: participantEntryStatusSchema,
});
export const teamRosterBasis = teamRosterTarget.extend({
  revision: z.number().int().positive(),
  source: z.enum(['FIRST_TEAM_RESULT', 'MIGRATED_ROSTER', 'APPROVED_ROSTER']),
  sourceResultId: z.string().nullable(),
  approval: z
    .object({
      workspaceId: z.string().uuid(),
      caseId: z.string().uuid(),
      decisionId: z.string().uuid(),
      decisionDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
      requestId: z.string().uuid(),
    })
    .optional(),
  filed: z.array(member),
  proposed: z.array(member),
  resultSources: z.array(z.object({ participantId: text, resultId: z.string(), filedTeamId: z.string().nullable() })),
});
export const rosterRequestPreview = z.object({ basis: teamRosterBasis, digest });
export const rosterRequestInput = teamRosterTarget.extend({
  id: z.string().uuid(),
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
const paperDigest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
export const filedRosterRuling = z.object({
  workspaceId: z.string().uuid(),
  meetId: z.string().uuid(),
  caseId: z.string().uuid(),
  requestId: z.string().uuid(),
  decisionId: z.string().uuid(),
  eventId: z.string().uuid(),
  teamId: text,
  decisionDigest: paperDigest,
  decisionRevision: version,
  documentDigest: paperDigest,
  baseRevision: version,
  resultingRevision: version,
  disposition: z.enum(['APPROVE_PROSPECTIVE_CHANGE', 'DENY_CHANGE', 'RETURN_FOR_REVIEW']),
  state: z.enum(['CURRENT', 'SUPERSEDED', 'REVIEW_REQUIRED']),
  recordedAt: z.string().datetime(),
});
export type FiledRosterRuling = z.infer<typeof filedRosterRuling>;
