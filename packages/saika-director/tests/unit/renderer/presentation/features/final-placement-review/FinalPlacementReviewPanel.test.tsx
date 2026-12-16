import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { FinalPlacementReviewPanel } from '@/renderer/presentation/features/final-placement-review/FinalPlacementReviewPanel';
import { finalPlacementReviewService } from '@/renderer/services';
import type { FinalPlacementReviewStatusDto } from '@/shared/ipc/contracts';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);

const result: FinalPlacementReviewStatusDto['results'][number] = {
  id: 'result',
  participantId: 'participant',
  sourceRank: 1,
  rank: 1,
  playerName: 'Athlete A',
  affiliation: 'JPN',
  firingPointNumber: 1,
  stage1Shots: [],
  stage1Total: 0,
  stage2Shots: [],
  stage2Total: 0,
  seriesScores: [],
  seriesShotCounts: [],
  baseTotalScore: 250.1,
  totalScore: 250.1,
  scoreAdjustment: 0,
  deductionTotal: 0,
  classificationCode: null,
  decisionCount: 0,
  projectionIssues: [],
  scoringRevision: 'a'.repeat(64),
  placementReviewId: null,
  placementReviewRequired: true,
  remarks: '',
  status: 'finished',
};

const review: NonNullable<FinalPlacementReviewStatusDto['currentReview']> = {
  id: 'review',
  eventId: 'event',
  type: 'REVIEW',
  scoringRevision: 'a'.repeat(64),
  placements: [{ resultId: 'result', participantId: 'participant', rank: 1 }],
  ruleReference: '6.17',
  statement: 'Reviewed',
  officialName: 'Jury A',
  recordedAt: '2026-09-09T10:00:00.000Z',
  reversesReviewId: null,
  active: true,
  current: true,
};

const status: FinalPlacementReviewStatusDto = {
  eventId: 'event',
  scoringRevision: 'a'.repeat(64),
  reviewRequired: true,
  issues: [],
  results: [result],
  currentReview: null,
  reviewHistory: [],
};

function renderPanel() {
  return render(<FinalPlacementReviewPanel eventId="event" onClose={() => {}} onChanged={() => {}} />);
}

describe('FinalPlacementReviewPanel', () => {
  it('shows a failed status load as its message or the fallback text', async () => {
    vi.mocked(finalPlacementReviewService.getStatus).mockResolvedValueOnce(fail('Event not found'));
    const { unmount } = renderPanel();
    expect(await screen.findByText('Event not found')).toBeVisible();
    unmount();

    vi.mocked(finalPlacementReviewService.getStatus).mockRejectedValueOnce('offline');
    renderPanel();
    expect(await screen.findByText('Failed to load Final placement review')).toBeVisible();
  });

  it('shows a failed review as its message or the fallback text', async () => {
    vi.mocked(finalPlacementReviewService.getStatus).mockResolvedValue(ok(status));
    vi.mocked(finalPlacementReviewService.record)
      .mockResolvedValueOnce(fail('Final ranks must be unique'))
      .mockRejectedValueOnce('offline');
    renderPanel();
    fireEvent.change(await screen.findByLabelText('Official / Jury member'), { target: { value: 'Jury A' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Record Final placement review' }));
    expect(await screen.findByText('Final ranks must be unique')).toBeVisible();
    fireEvent.submit(screen.getByRole('form', { name: 'Record Final placement review' }));
    expect(await screen.findByText('Failed to record Final placement review')).toBeVisible();
  });

  it('shows a failed revocation as its message or the fallback text', async () => {
    vi.mocked(finalPlacementReviewService.getStatus).mockResolvedValue(
      ok({ ...status, currentReview: review, reviewHistory: [review] }),
    );
    vi.mocked(finalPlacementReviewService.revoke)
      .mockResolvedValueOnce(fail('The review was already revoked'))
      .mockRejectedValueOnce('offline');
    renderPanel();
    fireEvent.change(await screen.findByLabelText('Official / Jury member'), { target: { value: 'Jury A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revoke current review' }));
    fireEvent.change(screen.getByLabelText('Revocation reason'), { target: { value: 'Wrong rank' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append revocation' }));
    expect(await screen.findByText('The review was already revoked')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Append revocation' }));
    expect(await screen.findByText('Failed to revoke Final placement review')).toBeVisible();
  });
});

describe('FinalPlacementReviewPanel placements and supplementary returns', () => {
  const second: FinalPlacementReviewStatusDto['results'][number] = {
    ...result,
    id: 'second',
    participantId: 'second-participant',
    playerName: 'Athlete B',
    sourceRank: 2,
    rank: 0,
  };
  const disqualified: FinalPlacementReviewStatusDto['results'][number] = {
    ...result,
    id: 'dsq',
    participantId: 'dsq-participant',
    playerName: 'Athlete C',
    sourceRank: 3,
    rank: 3,
    classificationCode: 'DSQ',
  };
  const branch = (id: string, ranks: [string, number][], ruleReference = '6.17.3') =>
    ({
      id,
      fileId: 'file-' + id,
      fileName: id + '.pdf',
      sha256: 'b'.repeat(64),
      scoringRevision: 'a'.repeat(64),
      recordedBy: 'Clerk',
      recordedAt: '2026-09-09T10:00:00.000Z',
      paper: {
        format: 'saika-final-placing-return-v1',
        receiptId: 'receipt-' + id,
        eventId: 'event',
        sourceCompetitionId: 'competition',
        rulePack: { id: 'issf-2025', version: '1' },
        ruleReference,
        rows: ranks.map(([resultId, rank]) => ({
          resultId,
          participantId: resultId + '-participant',
          rank,
          ordinaryTotal: 250,
          supplementalScoresX10: [101, 99],
        })),
      },
    }) as never;
  const rank = (name: string) => screen.getByLabelText('Reviewed rank for ' + name);

  it('fills reviewed ranks from the status and restores the source ranks', async () => {
    vi.mocked(finalPlacementReviewService.getStatus)
      .mockReset()
      .mockResolvedValue(ok({ ...status, results: [{ ...result, rank: 2 }, second, disqualified] }));
    renderPanel();
    expect(await screen.findByLabelText('Reviewed rank for Athlete A')).toHaveValue(2);
    expect(rank('Athlete B')).toHaveValue(2);
    expect(screen.queryByLabelText('Reviewed rank for Athlete C')).toBeNull();
    expect(screen.getAllByText('DSQ')).toHaveLength(2);
    fireEvent.change(rank('Athlete B'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Restore source ranks' }));
    expect(rank('Athlete A')).toHaveValue(1);
    expect(rank('Athlete B')).toHaveValue(2);
  });

  it('opens the returns with the one of the current review, files another and records the chosen return', async () => {
    const current = branch('current', [
      ['result', 2],
      ['second', 1],
    ]);
    const filed = branch(
      'filed',
      [
        ['result', 1],
        ['second', 2],
      ],
      '6.17.4',
    );
    const reviewed = { ...review, placingReturnId: 'current' };
    vi.mocked(finalPlacementReviewService.getStatus)
      .mockReset()
      .mockResolvedValueOnce(ok({ ...status, results: [result, second], currentReview: reviewed }))
      .mockResolvedValue(ok({ ...status, results: [result, second], currentReview: reviewed, reviewRequired: false }));
    vi.mocked(finalPlacementReviewService.getPlacingReturns)
      .mockReset()
      .mockResolvedValueOnce(ok({ attachments: [{ id: 'original', fileName: 'scan.pdf' }], branches: [current] }))
      .mockResolvedValue(ok({ attachments: [{ id: 'original', fileName: 'scan.pdf' }], branches: [current, filed] }));
    vi.mocked(finalPlacementReviewService.filePlacingReturn).mockReset().mockResolvedValue(ok(filed));
    vi.mocked(finalPlacementReviewService.record).mockReset().mockResolvedValue(ok(reviewed));
    const onChanged = vi.fn();
    render(<FinalPlacementReviewPanel eventId="event" onClose={() => {}} onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Supplementary returns' }));
    expect(await screen.findByLabelText('Return used for this review')).toHaveValue('current');
    expect(rank('Athlete A')).toHaveValue(2);
    expect(rank('Athlete B')).toHaveValue(1);
    expect(screen.getByLabelText('ISSF rule reference')).toHaveValue('6.17.3');
    expect(screen.getByText('Rule 6.17.3 · issf-2025')).toBeVisible();
    expect(screen.getByText('Athlete A · Supplementary scores 10.1, 9.9 · Place 2')).toBeVisible();
    const fileButton = screen.getByRole('button', { name: 'File supplementary return' });
    expect(fileButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Event evidence original'), { target: { value: 'original' } });
    fireEvent.change(screen.getByLabelText('Official / Jury member'), { target: { value: 'Jury A' } });
    fireEvent.click(fileButton);
    await waitFor(() => expect(screen.getByLabelText('Return used for this review')).toHaveValue('filed'));
    expect(finalPlacementReviewService.filePlacingReturn).toHaveBeenCalledWith({
      eventId: 'event',
      fileId: 'original',
      scoringRevision: 'a'.repeat(64),
      officialName: 'Jury A',
    });
    expect(rank('Athlete A')).toHaveValue(1);
    expect(screen.getByLabelText('ISSF rule reference')).toHaveValue('6.17.4');
    fireEvent.click(screen.getByRole('button', { name: 'Record amended placements' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(finalPlacementReviewService.record).toHaveBeenCalledWith({
      eventId: 'event',
      scoringRevision: 'a'.repeat(64),
      placements: [
        { resultId: 'result', participantId: 'participant', rank: 1 },
        { resultId: 'second', participantId: 'second-participant', rank: 2 },
      ],
      placingReturnId: 'filed',
      ruleReference: '6.17.4',
      statement: 'Final placements reviewed against elimination and shoot-off history',
      officialName: 'Jury A',
    });
    expect(finalPlacementReviewService.getStatus).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('button', { name: 'Supplementary returns' })).toBeVisible();
    expect(rank('Athlete A')).toHaveValue(1);
  });

  it('chooses no return and keeps the ranks of the status for an unknown one', async () => {
    vi.mocked(finalPlacementReviewService.getStatus)
      .mockReset()
      .mockResolvedValue(ok({ ...status, results: [{ ...result, rank: 2 }, second] }));
    vi.mocked(finalPlacementReviewService.getPlacingReturns)
      .mockReset()
      .mockResolvedValueOnce(fail('Returns unavailable'))
      .mockResolvedValue(ok({ attachments: [], branches: [branch('one', [['result', 1]])] }));
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Supplementary returns' }));
    expect(await screen.findByText('Returns unavailable')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Supplementary returns' }));
    const choice = await screen.findByLabelText('Return used for this review');
    expect(choice).toHaveValue('');
    expect(screen.queryByText('Returns unavailable')).toBeNull();
    fireEvent.change(choice, { target: { value: 'one' } });
    expect(rank('Athlete A')).toHaveValue(1);
    expect(rank('Athlete B')).toHaveValue(0);
    fireEvent.change(choice, { target: { value: '' } });
    expect(rank('Athlete A')).toHaveValue(2);
    expect(screen.getByLabelText('ISSF rule reference')).toHaveValue('6.17.3');
  });

  it('revokes the current review and reloads the status', async () => {
    vi.mocked(finalPlacementReviewService.getStatus)
      .mockReset()
      .mockResolvedValueOnce(ok({ ...status, currentReview: review, reviewHistory: [review] }))
      .mockResolvedValue(ok({ ...status, reviewHistory: [{ ...review, current: false, active: false }] }));
    vi.mocked(finalPlacementReviewService.revoke).mockReset().mockResolvedValue(ok(review));
    const onChanged = vi.fn();
    render(<FinalPlacementReviewPanel eventId="event" onClose={() => {}} onChanged={onChanged} />);
    fireEvent.change(await screen.findByLabelText('Official / Jury member'), { target: { value: 'Jury A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revoke current review' }));
    fireEvent.change(screen.getByLabelText('Revocation reason'), { target: { value: 'Wrong rank' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append revocation' }));
    expect(await screen.findByText('History')).toBeVisible();
    expect(finalPlacementReviewService.revoke).toHaveBeenCalledWith({
      reviewId: 'review',
      ruleReference: '6.17',
      reason: 'Wrong rank',
      officialName: 'Jury A',
    });
    expect(screen.queryByLabelText('Revocation reason')).toBeNull();
    expect(screen.getByRole('button', { name: 'Record placement review' })).toBeVisible();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});
