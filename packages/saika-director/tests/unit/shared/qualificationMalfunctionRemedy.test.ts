import { describe, expect, it } from 'vitest';

import {
  qualificationMalfunctionRemedy,
  type QualificationMalfunctionRemedyCase,
} from '@/shared/qualificationMalfunctionRemedy';

const value = (
  treatment: QualificationMalfunctionRemedyCase['policySnapshot']['stages'][number]['allowableTreatment'] | null,
  overrides: Partial<QualificationMalfunctionRemedyCase> = {},
): QualificationMalfunctionRemedyCase => ({
  claimMode: 'CLAIM',
  phase: 'MATCH',
  stageId: 'stage-1',
  seriesShotLimit: 5,
  recordedShots: 3,
  policySnapshot: { stages: treatment ? [{ stageId: 'stage-1', allowableTreatment: treatment }] : [] },
  ...overrides,
});
const continueTreatment = { type: 'CONTINUE_WITHIN_ORIGINAL_TIME' as const };

describe('qualificationMalfunctionRemedy', () => {
  it('requires no action for a documentation-only record, also before a ruling', () => {
    expect(qualificationMalfunctionRemedy(value(null, { claimMode: 'DOCUMENTATION_ONLY' }), null)).toEqual({
      remedy: 'NO_FURTHER_ACTION',
      shotsToFire: 0,
    });
  });

  it('waits for a ruling, scores a non-allowable malfunction as a miss and continues in sighting', () => {
    expect(qualificationMalfunctionRemedy(value(continueTreatment), null)).toEqual({ missing: 'CLASSIFICATION' });
    expect(qualificationMalfunctionRemedy(value(null), 'NON_ALLOWABLE')).toEqual({
      remedy: 'SCORE_UNFIRED_AS_MISS',
      shotsToFire: 0,
    });
    expect(qualificationMalfunctionRemedy(value(null, { phase: 'SIGHTING' }), 'ALLOWABLE')).toEqual({
      remedy: 'CONTINUE_WITHIN_ORIGINAL_TIME',
      shotsToFire: 0,
    });
  });

  it('applies the stage treatment of an allowable malfunction, or names what is missing', () => {
    expect(qualificationMalfunctionRemedy(value(continueTreatment), 'ALLOWABLE')).toEqual({
      remedy: 'CONTINUE_WITHIN_ORIGINAL_TIME',
      shotsToFire: 0,
    });
    const repeat = {
      type: 'REPEAT_FULL_SERIES' as const,
      shots: 5,
      scoreCombination: 'LOWEST_PER_TARGET' as const,
      scoreCount: 5,
      secondMalfunction: 'ZERO_FILL_ROW_WITH_MOST_RECORDED_SHOTS' as const,
      incidentForm: 'RFPM' as const,
    };
    expect(qualificationMalfunctionRemedy(value(repeat), 'ALLOWABLE')).toEqual({
      remedy: 'REPEAT_FULL_SERIES',
      shotsToFire: 5,
    });
    const completion = {
      type: 'COMPLETE_REMAINING_SHOTS' as const,
      execution: { mode: 'FIRST_EXPOSURE_OF_NEXT_SERIES' as const },
      scoreCombination: 'NORMAL_SERIES' as const,
      incidentForm: 'IR' as const,
    };
    expect(qualificationMalfunctionRemedy(value(completion), 'ALLOWABLE')).toEqual({
      remedy: 'COMPLETE_REMAINING_SHOTS',
      shotsToFire: 2,
    });
    expect(qualificationMalfunctionRemedy(value(completion, { seriesShotLimit: null }), 'ALLOWABLE')).toEqual({
      missing: 'SERIES_SHOT_LIMIT',
    });
    expect(qualificationMalfunctionRemedy(value(null), 'ALLOWABLE')).toEqual({ missing: 'STAGE_TREATMENT' });
  });
});
