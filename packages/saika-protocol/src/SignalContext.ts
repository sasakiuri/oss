// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';

import { compareUtcInstants } from './compareUtcInstants';

/** Series position captured by the EST complaint and Qualification malfunction signals. */
export const signalContextShape = {
  competitionId: z.string().uuid(),
  sessionId: z.string().uuid(),
  participantId: z.string().min(1),
  participantName: z.string().min(1),
  startNumber: z.string().min(1).nullable(),
  phase: z.enum(['SIGHTING', 'MATCH']),
  stageIndex: z.number().int().nonnegative(),
  seriesIndex: z.number().int().nonnegative(),
  seriesShotLimit: z.number().int().positive().nullable(),
  recordedShots: z.number().int().nonnegative(),
  timedTargetProgramId: z.string().min(1).nullable(),
  exposureIndex: z.number().int().nonnegative().nullable(),
};

type SignalContext = z.infer<z.ZodObject<typeof signalContextShape>>;

export function refineSignalContext(snapshot: SignalContext, context: z.core.$RefinementCtx<SignalContext>): void {
  if (snapshot.seriesShotLimit !== null && snapshot.recordedShots > snapshot.seriesShotLimit) {
    context.addIssue({
      code: 'custom',
      path: ['recordedShots'],
      message: 'Recorded shots cannot exceed the series shot limit',
    });
  }
  if (snapshot.exposureIndex !== null && !snapshot.timedTargetProgramId) {
    context.addIssue({
      code: 'custom',
      path: ['exposureIndex'],
      message: 'An exposure index requires a timed-target program',
    });
  }
}

/** Fields surrounding the signal-specific issue and observation, kept in wire order. */
export const signalIdentityShape = {
  schemaVersion: z.literal(1),
  laneId: z.string().uuid(),
  status: z.enum(['ACTIVE', 'CLEARED']),
  signalId: z.string().uuid().nullable(),
};

export const signalHistoryShape = {
  message: z.string().max(500).nullable(),
  signalledAt: z.string().datetime().nullable(),
  clearedAt: z.string().datetime().nullable(),
  clearedBy: z.string().min(1).nullable(),
  publishedAt: z.string().datetime(),
};

type SignalState = z.infer<z.ZodObject<typeof signalIdentityShape & typeof signalHistoryShape>> & {
  context: SignalContext | null;
  issue?: string | null;
};

/** Only the EST schema retains an issue. An empty cleared signal has neither an ID nor a history. */
export function refineSignalHistory(state: SignalState, context: z.core.$RefinementCtx<SignalState>): void {
  const requiresIssue = 'issue' in state;
  const { signalledAt } = state;
  const missingObservation = !state.context || !signalledAt || (requiresIssue && !state.issue);
  if (state.status === 'ACTIVE') {
    if (!state.signalId || missingObservation) {
      context.addIssue({
        code: 'custom',
        message: requiresIssue
          ? 'An active signal requires identity, issue, context and time'
          : 'An active signal requires identity, context and time',
      });
    }
    if (state.clearedAt || state.clearedBy) {
      context.addIssue({ code: 'custom', message: 'An active signal cannot contain clearance data' });
    }
    return;
  }

  if (state.signalId) {
    if (missingObservation || !state.clearedAt || !state.clearedBy?.trim()) {
      context.addIssue({ code: 'custom', message: 'A cleared signal history is incomplete' });
    } else if (compareUtcInstants(state.clearedAt, signalledAt) < 0) {
      context.addIssue({ code: 'custom', path: ['clearedAt'], message: 'clearedAt cannot precede signalledAt' });
    }
    return;
  }

  if (state.issue || state.context || state.message || state.signalledAt || state.clearedAt || state.clearedBy) {
    context.addIssue({ code: 'custom', message: 'An empty cleared state cannot contain signal history' });
  }
}
