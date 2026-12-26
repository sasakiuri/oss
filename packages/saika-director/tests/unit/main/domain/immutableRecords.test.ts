// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { AthleteIdentity } from '@/main/modules/athlete-sanctions/domain/AthleteIdentity';
import { EstInspectionPlan } from '@/main/modules/est-championship-inspections/domain/EstChampionshipInspection';
import { FinalPlacementReviewEntry } from '@/main/modules/final-placement-review/domain/FinalPlacementReviewEntry';
import { TargetRecoveryAssessment } from '@/main/modules/range-interruptions/domain/TargetRecoveryAssessment';

const when = new Date('2026-08-29T04:00:00Z');

function expectFields(actual: object, expected: object) {
  expect(actual).toEqual(expected);
  expect(Object.keys(actual)).toEqual(Object.keys(expected));
  expect(Object.isFrozen(actual)).toBe(true);
}

describe('immutable journal records', () => {
  it('revalidates the original athlete identity, including its normalized ISSF ID', () => {
    const input = {
      id: 'athlete',
      championshipId: 'meet',
      displayName: ' Athlete A ',
      issfId: ' abc123 ',
      createdBy: 'Clerk',
      creationStatement: 'Registration',
      createdAt: when,
    };
    const expected = { ...input, displayName: 'Athlete A', issfId: 'ABC123' };
    const identity = AthleteIdentity.create(input);
    expectFields(identity, expected);
    expect(identity.createdAt).not.toBe(when);
    expectFields(AthleteIdentity.reconstruct(input), expected);
    expect(AthleteIdentity.reconstruct({ ...input, id: '' }).id).not.toBe('');
    expect(() => AthleteIdentity.create({ ...input, id: ' ' })).toThrow('id is required');
  });

  it('keeps the inspection plan ID and freezes an independent list of unique targets', () => {
    const input = {
      id: '',
      championshipId: 'meet',
      versionNumber: 2,
      targetIdentifiers: [' A ', 'B', 'A'],
      methodStatement: 'Visual',
      createdBy: 'Delegate',
      createdAt: when,
    };
    const plan = EstInspectionPlan.reconstruct(input);
    expectFields(plan, { ...input, targetIdentifiers: ['A', 'B'] });
    expect(plan.createdAt).not.toBe(when);
    expect(Object.isFrozen(plan.targetIdentifiers)).toBe(true);
    expect(Object.isFrozen(input.targetIdentifiers)).toBe(false);
    expect(() => EstInspectionPlan.reconstruct({ ...input, versionNumber: 0 })).toThrow(/versionNumber/);
  });

  it('distinguishes omitted repair and reserve facts from the values in a later assessment', () => {
    const input = {
      id: '',
      caseId: 'case',
      movedToReserveFiringPoint: false,
      statement: 'Check',
      officialName: 'Jury',
      assessedAt: when,
    };
    const original = TargetRecoveryAssessment.create(input);
    expect(original.id).not.toBe('');
    expect(original.repairCompletedAt).toBeNull();
    expect(original.reserveFiringPointNumber).toBeNull();
    expectFields(TargetRecoveryAssessment.reconstruct(original), original);
    expect(() => TargetRecoveryAssessment.reconstruct({ ...original, id: '' })).toThrow('id is required');
    const facts = {
      id: 'assessment',
      caseId: input.caseId,
      repairCompletedAt: new Date(when.getTime() - 9000),
      movedToReserveFiringPoint: true,
      reserveFiringPointNumber: 5,
      statement: 'Moved',
      officialName: 'Officer',
      assessedAt: when,
    };
    const assessment = TargetRecoveryAssessment.create(facts);
    expectFields(assessment, facts);
    const restored = TargetRecoveryAssessment.reconstruct(assessment);
    expectFields(restored, facts);
    expect(restored.repairCompletedAt).not.toBe(assessment.repairCompletedAt);
    expect(restored.assessedAt).not.toBe(assessment.assessedAt);
    expect(() => TargetRecoveryAssessment.create({ ...facts, reserveFiringPointNumber: 0 })).toThrow(
      'reserveFiringPointNumber must be positive',
    );
  });

  it('preserves the review and return links, copies placements and reads stored text verbatim', () => {
    const placements = [{ resultId: 'result', participantId: 'participant', rank: 1 }];
    const input = {
      eventId: 'event',
      scoringRevision: 'b'.repeat(64),
      placements,
      ruleReference: 'Rule',
      statement: 'Review',
      officialName: 'Jury',
      recordedAt: when,
      placingReturnId: 'return',
    };
    const review = FinalPlacementReviewEntry.createReview(input);
    const revocation = FinalPlacementReviewEntry.createRevocation(review, {
      ruleReference: 'Other rule',
      reason: ' Void ',
      officialName: 'Officer',
      recordedAt: when,
    });
    const expected = {
      id: revocation.id,
      eventId: 'event',
      type: 'REVOCATION' as const,
      scoringRevision: input.scoringRevision,
      placements,
      ruleReference: 'Other rule',
      statement: 'Void',
      officialName: 'Officer',
      recordedAt: when,
      reversesReviewId: review.id,
      placingReturnId: 'return',
    };
    expectFields(revocation, expected);
    const stored = { ...expected, statement: ' Original ' };
    const restored = FinalPlacementReviewEntry.reconstruct({ ...stored });
    expectFields(restored, stored);
    for (const entry of [review, revocation, restored]) {
      expect(entry.recordedAt).not.toBe(when);
      expect(Object.isFrozen(entry.placements)).toBe(true);
      expect(Object.isFrozen(entry.placements[0])).toBe(true);
      expect(entry.placements[0]).not.toBe(placements[0]);
    }
    expect(revocation.placements[0]).not.toBe(review.placements[0]);
    expect(Object.isFrozen(placements[0])).toBe(false);
  });
});
