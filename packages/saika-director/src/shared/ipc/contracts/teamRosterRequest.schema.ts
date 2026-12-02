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
  source: z.enum(['FIRST_TEAM_RESULT', 'MIGRATED_ROSTER']),
  sourceResultId: z.string().nullable(),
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
