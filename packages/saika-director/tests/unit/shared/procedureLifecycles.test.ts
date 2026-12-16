import { describe, expect, it } from 'vitest';

import { caseEntryTypes, caseEvidenceAddable, caseLinksEditable } from '@/shared/caseLifecycle';
import { finalRecoveryEntryTypes, FINAL_RECOVERY_LIFECYCLE } from '@/shared/finalRecoveryLifecycle';
import { lifecycleStatus } from '@/shared/procedureLifecycle';
import {
  QUALIFICATION_MALFUNCTION_LIFECYCLE,
  qualificationMalfunctionEntryTypes,
} from '@/shared/qualificationMalfunctionLifecycle';

describe('procedure lifecycles', () => {
  it('offers the Final recovery entries of each status', () => {
    expect({
      OPEN: finalRecoveryEntryTypes('OPEN'),
      STOPPED: finalRecoveryEntryTypes('STOPPED'),
      RULING_RECORDED: finalRecoveryEntryTypes('RULING_RECORDED'),
      RECOVERY_AUTHORIZED: finalRecoveryEntryTypes('RECOVERY_AUTHORIZED'),
      RESUMED: finalRecoveryEntryTypes('RESUMED'),
      COMPLETED: finalRecoveryEntryTypes('COMPLETED'),
      VOID: finalRecoveryEntryTypes('VOID'),
    }).toEqual({
      OPEN: ['STOP_RECORDED', 'JURY_RULING', 'NOTE', 'VOID'],
      STOPPED: ['JURY_RULING', 'NOTE', 'VOID'],
      RULING_RECORDED: ['REMEDY_AUTHORIZED', 'NOTE', 'VOID'],
      RECOVERY_AUTHORIZED: ['REMEDY_AUTHORIZED', 'RESUMED', 'COMPLETED', 'NOTE', 'VOID'],
      RESUMED: ['COMPLETED', 'NOTE', 'VOID'],
      COMPLETED: ['NOTE', 'VOID'],
      VOID: [],
    });
  });

  it('offers the entries and actions of an adjudication or irregular shot case by status', () => {
    const statuses = ['OPEN', 'REFERRED', 'RESOLVED', 'CLOSED', 'VOID'] as const;
    expect(Object.fromEntries(statuses.map((status) => [status, caseEntryTypes(status)]))).toEqual({
      OPEN: ['NOTE', 'REFERRED', 'RESOLVED', 'VOID'],
      REFERRED: ['NOTE', 'RESOLVED', 'VOID'],
      RESOLVED: ['NOTE', 'CLOSED', 'REOPENED', 'VOID'],
      CLOSED: ['NOTE', 'REOPENED'],
      VOID: [],
    });
    expect(statuses.filter(caseLinksEditable)).toEqual(['OPEN', 'REFERRED', 'RESOLVED']);
    expect(statuses.filter(caseEvidenceAddable)).toEqual(['OPEN', 'REFERRED']);
  });

  it('offers the malfunction entries of each status under the case policy', () => {
    const offered = (
      status: Parameters<typeof qualificationMalfunctionEntryTypes>[0],
      allowable = true,
      juryMayExtendRepair = true,
    ) => qualificationMalfunctionEntryTypes(status, { allowable, juryMayExtendRepair });

    expect(offered('OPEN')).toEqual(['NOTE', 'INSPECTION_RECORDED', 'VOID']);
    expect(offered('INSPECTED')).toEqual(['NOTE', 'INSPECTION_RECORDED', 'CLASSIFIED', 'VOID']);
    expect(offered('CLASSIFIED')).toEqual(['NOTE', 'CLASSIFIED', 'REPAIR_STARTED', 'REMEDY_AUTHORIZED', 'VOID']);
    expect(offered('CLASSIFIED', false)).toEqual(['NOTE', 'CLASSIFIED', 'REMEDY_AUTHORIZED', 'VOID']);
    expect(offered('REPAIRING')).toEqual(['NOTE', 'REPAIR_EXTENDED', 'REPAIR_COMPLETED', 'VOID']);
    expect(offered('REPAIRING', true, false)).toEqual(['NOTE', 'REPAIR_COMPLETED', 'VOID']);
    expect(offered('REPAIRED')).toEqual(['NOTE', 'REMEDY_AUTHORIZED', 'VOID']);
    expect(offered('RECOVERY_AUTHORIZED')).toEqual(['NOTE', 'REMEDY_AUTHORIZED', 'EXECUTION_RECORDED', 'VOID']);
    expect(offered('EXECUTED')).toEqual(['NOTE', 'SCORE_SETTLED', 'VOID']);
    expect(offered('SETTLED')).toEqual(['NOTE', 'COMPLETED', 'VOID']);
    expect(offered('COMPLETED')).toEqual(['NOTE', 'VOID']);
    expect(offered('VOID')).toEqual([]);
  });

  it('folds recorded entries into the status they leave the case in', () => {
    const types = (...values: string[]) => values.map((type) => ({ type }));

    expect(
      lifecycleStatus(FINAL_RECOVERY_LIFECYCLE, 'OPEN', types('STOP_RECORDED', 'NOTE', 'JURY_RULING') as never),
    ).toBe('RULING_RECORDED');
    expect(
      lifecycleStatus(
        QUALIFICATION_MALFUNCTION_LIFECYCLE,
        'OPEN',
        types('INSPECTION_RECORDED', 'CLASSIFIED', 'REPAIR_STARTED', 'REPAIR_EXTENDED', 'REPAIR_COMPLETED') as never,
      ),
    ).toBe('REPAIRED');
    expect(
      lifecycleStatus(
        QUALIFICATION_MALFUNCTION_LIFECYCLE,
        'OPEN',
        types('SCORE_SETTLED', 'COMPLETED', 'SCORE_REOPENED', 'NOTE') as never,
      ),
    ).toBe('EXECUTED');
  });
});
