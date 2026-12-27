// SPDX-License-Identifier: Apache-2.0
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { QualificationRecoveryExecutionPanel } from '@/renderer/presentation/features/range-interruptions/QualificationRecoveryExecutionPanel';
import type { RangeInterruptionCaseDto } from '@/shared/ipc/contracts';

import { COMPETITION_ID, DECISION_ID, fixture, qualificationFixture, retainSeriesFixture } from './fixtures';

function panel(interruption: RangeInterruptionCaseDto, competitionId?: string, saving = false) {
  return (
    <QualificationRecoveryExecutionPanel
      interruption={interruption}
      competitionId={competitionId}
      saving={saving}
      onStart={async () => true}
      onCancel={async () => true}
      onAdjudicate={async () => true}
    />
  );
}

const button = (name: string) => screen.getByRole('button', { name });

describe('Qualification recovery execution', () => {
  it('has no firing controls without a decision or when the Jury retains the recorded series', () => {
    const view = render(panel(fixture(), COMPETITION_ID));
    expect(view.container).toBeEmptyDOMElement();
    view.rerender(panel(retainSeriesFixture(), COMPETITION_ID));
    expect(view.container).toBeEmptyDOMElement();
  });

  it('shows only the phase authorized by the Jury when it differs from the recommendation', () => {
    const seriesOnly = qualificationFixture();
    const seriesDecision = seriesOnly.qualificationTimedTargetRecoveryDecisions[0]!;
    seriesDecision.authorizedRecovery.extraSightingSeriesShots = 0;
    seriesDecision.followsRecommendation = false;
    const view = render(panel(seriesOnly, COMPETITION_ID));
    expect(button('Start series recovery')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Start extra sighting' })).toBeNull();

    const sightingOnly = retainSeriesFixture();
    const sightingDecision = sightingOnly.qualificationTimedTargetRecoveryDecisions[0]!;
    sightingDecision.authorizedRecovery.extraSightingSeriesShots = 5;
    sightingDecision.followsRecommendation = false;
    view.rerender(panel(sightingOnly, COMPETITION_ID));
    expect(button('Start extra sighting')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Start series recovery' })).toBeNull();
  });

  it('keeps superseded executions in the history without using them for the current controls', () => {
    const record = qualificationFixture('CANCELLED');
    const original = record.qualificationTimedTargetRecoveryDecisions[0]!;
    record.qualificationTimedTargetRecoveryDecisions.push({
      ...original,
      id: '88888888-8888-4888-8888-888888888888',
      supersedesDecisionId: DECISION_ID,
    });
    render(panel(record, COMPETITION_ID));
    expect(screen.getByText('Decision 88888888')).toBeInTheDocument();
    expect(screen.getByText('Recorded execution history (1)')).toBeInTheDocument();
    expect(button('Start extra sighting')).toBeEnabled();
    expect(button('Start series recovery')).toBeEnabled();
  });

  it('distinguishes a pending start from a failed one when enabling the other phase', () => {
    const view = render(panel(qualificationFixture('REQUESTED'), COMPETITION_ID));
    expect(button('Retry series recovery start')).toBeEnabled();
    expect(button('Start extra sighting')).toBeDisabled();
    view.rerender(panel(qualificationFixture('COMMAND_FAILED'), COMPETITION_ID));
    expect(button('Retry series recovery start')).toBeEnabled();
    expect(button('Start extra sighting')).toBeEnabled();
  });

  it('blocks the series during extra sighting and releases it when sighting is complete', () => {
    const record = qualificationFixture('RUNNING');
    const sighting = record.qualificationRecoveryExecutions[0]!;
    sighting.phase = 'EXTRA_SIGHTING';
    sighting.authorization = { phase: 'EXTRA_SIGHTING', shotsToFire: 5 };
    const view = render(panel(record, COMPETITION_ID));
    expect(button('Start series recovery')).toBeDisabled();
    expect(button('Cancel run')).toBeEnabled();
    const completed = { ...sighting, status: 'COMPLETED' as const };
    view.rerender(panel({ ...record, qualificationRecoveryExecutions: [completed] }, COMPETITION_ID));
    expect(button('Start series recovery')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Cancel run' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review and apply score' })).toBeNull();
  });

  it.each([
    ['outside the competition workspace', undefined, 'ENDED', false],
    ['before the interruption ends', COMPETITION_ID, 'OPEN', false],
    ['while saving', COMPETITION_ID, 'ENDED', true],
  ] as const)('disables both starts %s', (_reason, competitionId, status, saving) => {
    const record = qualificationFixture();
    const view = render(panel({ ...record, status }, competitionId, saving));
    expect(button('Start extra sighting')).toBeDisabled();
    expect(button('Start series recovery')).toBeDisabled();
    view.rerender(panel(record, COMPETITION_ID));
    expect(button('Start extra sighting')).toBeEnabled();
    expect(button('Start series recovery')).toBeEnabled();
  });
});
