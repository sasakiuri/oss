// SPDX-License-Identifier: Apache-2.0
import type { ITimedTargetControl, TimedTargetEnforcementMode, TimedTargetShotDecision } from './ITimedTargetControl';
import type { TimedTargetSequenceRecord, TimedTargetAcceptedShot } from './ITimedTargetSequenceRepository';
import type { IShotTimingPolicy } from './ShotTimingPolicy';
import { projectTimedTargetSchedule } from './TimedTargetSchedule';

interface Evaluation {
  decision: TimedTargetShotDecision;
  acceptance?: Pick<TimedTargetAcceptedShot, 'sequenceId' | 'exposureIndex'>;
}

type Identity = Pick<TimedTargetShotDecision, 'purpose' | 'sequenceId' | 'targetProfileId' | 'executionContext'>;

/** An allowed observation does not always consume a slot in the exposure. */
export function evaluateTimedTargetShot(
  input: Parameters<ITimedTargetControl['tryAcceptShot']>[0],
  record: TimedTargetSequenceRecord | null,
  mode: TimedTargetEnforcementMode,
  policy?: IShotTimingPolicy,
): Evaluation {
  const disabled = mode === 'DISABLED';
  // The routing request also lists the enclosing series and sighting programs. Neither may
  // provide a green exposure, scoring profile or acquisition owner for an independent shoot-off.
  const shootOff = input.expectedShootOffProgramId !== undefined;
  const schedule = shootOff && record?.schedule.purpose !== 'SHOOT_OFF' ? undefined : record?.schedule;
  const identity: Identity =
    schedule && (disabled || schedule.competitionId === input.competitionId)
      ? {
          purpose: schedule.purpose,
          targetProfileId: schedule.targetProfileId,
          sequenceId: schedule.sequenceId,
          ...(schedule.executionContext ? { executionContext: schedule.executionContext } : {}),
        }
      : {
          purpose: shootOff ? 'SHOOT_OFF' : 'MATCH',
          targetProfileId: input.targetProfileId,
          sequenceId: null,
        };

  function decide(
    fields: Omit<TimedTargetShotDecision, keyof Identity | 'governed' | 'warning'>,
    warning: string | null = null,
  ): Evaluation {
    return { decision: Object.freeze({ governed: true, ...identity, ...fields, warning }) };
  }
  function outside(reason: string, exposureIndex: number | null = null): Evaluation {
    const allowed = mode === 'ADVISORY';
    return decide({ allowed, exposureIndex, reason }, allowed ? reason : null);
  }

  if (disabled)
    return decide({
      allowed: true,
      exposureIndex: null,
      reason: 'Timed target enforcement is disabled by local policy',
    });
  if (!record || !schedule || schedule.competitionId !== input.competitionId) {
    const expected = input.expectedShootOffProgramId ?? input.expectedMatchProgramId;
    return outside(`No timed target sequence is available for program ${expected ?? 'the current series'}`);
  }
  const expectedProgramId =
    schedule.purpose === 'SIGHTING'
      ? input.expectedSightingProgramId
      : schedule.purpose === 'SHOOT_OFF'
        ? input.expectedShootOffProgramId
        : input.expectedMatchProgramId;
  if (!expectedProgramId || schedule.programId !== expectedProgramId) {
    return outside(
      `Timed target program ${schedule.programId} does not match the expected ${expectedProgramId ?? 'sighting program'}`,
    );
  }
  const timing = policy?.assess(input, schedule);
  const cancelled = record.terminalStatus === 'CANCELLED';
  if (timing?.requiresReview && !cancelled)
    return decide({
      allowed: false,
      timingReviewRequired: true,
      exposureIndex: null,
      reason: `${timing.reason}; sequenceId=${schedule.sequenceId}`,
    });
  const { shotWindowOpen, exposureIndex, phase } = projectTimedTargetSchedule(schedule, input.firedAt);
  if (cancelled)
    return outside(
      `Timed target sequence was cancelled: ${record.terminalReason ?? 'no reason recorded'}`,
      exposureIndex,
    );
  if (!shotWindowOpen || exposureIndex === null)
    return outside(`Shot was observed during timed target phase ${phase}`, exposureIndex);
  const alreadyRecorded = record.acceptedShots.find((shot) => shot.observationId === input.observationId);
  if (alreadyRecorded)
    return decide({
      allowed: true,
      exposureIndex: alreadyRecorded.exposureIndex,
      reason: 'Observation was already accepted in this timed target exposure',
    });
  const { maximumShots } = schedule.exposures[exposureIndex]!;
  if (record.acceptedShots.filter((shot) => shot.exposureIndex === exposureIndex).length >= maximumShots) {
    return outside(
      `Exposure ${exposureIndex + 1} already contains its maximum of ${maximumShots} shot(s)`,
      exposureIndex,
    );
  }
  return {
    ...decide({
      allowed: true,
      exposureIndex,
      reason: 'Shot is inside the valid EST recording window',
      ...(timing ? { timingEvidence: timing.reason } : {}),
    }),
    acceptance: { sequenceId: schedule.sequenceId, exposureIndex },
  };
}
