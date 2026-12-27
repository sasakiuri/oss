// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

import { ShotTimingSettingsSchema } from './ShotTimingSettings';

const TimedTargetExecutionContextSchema = z.object({
  shotDisposition: z.literal('ISOLATED'),
  owner: z.string().trim().min(1).max(100),
  referenceId: z.string().trim().min(1).max(200),
});

const TimedTargetStateFields = z.object({
  sequenceId: z.string().uuid(),
  competitionId: z.string().uuid(),
  programId: z.string().min(1),
  programLabel: z.string().min(1),
  purpose: z.enum(['SIGHTING', 'MATCH', 'SHOOT_OFF']),
  stageIndex: z.number().int().nonnegative(),
  seriesIndex: z.number().int().nonnegative(),
  targetProfileId: z.string().min(1),
  ruleReference: z.string().min(1),
  phase: z.enum(['ARMED', 'LOAD', 'ATTENTION', 'FIRING', 'AFTER_TIME', 'BETWEEN_EXPOSURES', 'COMPLETE', 'CANCELLED']),
  signal: z.enum(['RED', 'GREEN']),
  shotWindowOpen: z.boolean(),
  exposureIndex: z.number().int().nonnegative().nullable(),
  exposureCount: z.number().int().positive(),
  acceptedShotsInExposure: z.number().int().nonnegative(),
  loadAt: z.string().datetime(),
  attentionAt: z.string().datetime(),
  completesAt: z.string().datetime(),
  nextLoadAllowedAt: z.string().datetime(),
  nextTransitionAt: z.string().datetime().nullable(),
  terminalReason: z.string().nullable(),
  timingSettings: ShotTimingSettingsSchema.optional(),
  commandPause: z
    .object({
      mode: z.enum(['DISABLED', 'ADVISORY', 'REQUIRED']),
      ruleReference: z.string().min(1),
      minimumSeconds: z.number().positive(),
      unloadAt: z.string().datetime().nullable(),
      officialName: z.string().nullable(),
      nextLoadAllowedAt: z.string().datetime().nullable(),
      blocked: z.boolean(),
    })
    .optional(),

  executionContext: TimedTargetExecutionContextSchema.optional(),
});

// Lane projects one phase into both IPC and MQTT. After-time still accepts
// shots recorded by the target, but it never extends the green signal.
export const TimedTargetStateSchema = TimedTargetStateFields.superRefine((state, ctx) => {
  const { phase, exposureIndex, nextTransitionAt } = state;
  const recording = phase === 'FIRING' || phase === 'AFTER_TIME';
  const terminal = phase === 'COMPLETE' || phase === 'CANCELLED';
  function invalid(field: keyof typeof state, message: string) {
    ctx.addIssue({ code: 'custom', path: [field], message });
  }

  if (state.signal !== (phase === 'FIRING' ? 'GREEN' : 'RED')) {
    invalid('signal', 'Only the firing phase has a green signal');
  }
  if (state.shotWindowOpen !== recording) {
    invalid('shotWindowOpen', 'Recording is open during firing and after-time only');
  }
  if (recording ? exposureIndex === null || exposureIndex >= state.exposureCount : exposureIndex !== null) {
    invalid('exposureIndex', 'An open recording window must identify an existing exposure');
  }
  if (!recording && state.acceptedShotsInExposure !== 0) {
    invalid('acceptedShotsInExposure', 'There is no current exposure to count shots for');
  }
  const load = Date.parse(state.loadAt);
  const attention = Date.parse(state.attentionAt);
  const end = Date.parse(state.completesAt);
  if (attention < load || attention >= end) {
    invalid('attentionAt', 'Attention must be at or after LOAD and before the end of the sequence');
  }
  if (terminal !== (nextTransitionAt === null)) {
    invalid('nextTransitionAt', 'Only an active sequence has a next transition');
  } else if (nextTransitionAt) {
    const next = Date.parse(nextTransitionAt);
    const scheduled =
      phase === 'ARMED' ? next === load : phase === 'LOAD' ? next === attention : next > attention && next <= end;
    if (!scheduled) invalid('nextTransitionAt', 'The next transition must agree with the current phase and schedule');
  }
});

export const TimedTargetStatePayloadSchema = TimedTargetStateSchema.safeExtend({
  schemaVersion: z.literal(1),
  laneId: z.string().uuid(),
  enforcementMode: z.enum(['DISABLED', 'ADVISORY', 'REQUIRED']),
  publishedAt: z.string().datetime(),
});

export type TimedTargetStateDto = z.infer<typeof TimedTargetStateSchema>;
export type TimedTargetStatePayload = z.infer<typeof TimedTargetStatePayloadSchema>;
