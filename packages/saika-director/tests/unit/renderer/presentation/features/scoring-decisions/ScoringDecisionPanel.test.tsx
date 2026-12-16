import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ScoringDecisionPanel } from '@/renderer/presentation/features/scoring-decisions/ScoringDecisionPanel';
import { scoringDecisionsService } from '@/renderer/services';
import type { ScoringDecisionDto } from '@/shared/ipc/contracts';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
vi.mock('@/renderer/presentation/features/score-corrections/ScoreCorrectionPanel', () => ({
  ScoreCorrectionPanel: () => null,
}));

const result = {
  id: 'result',
  status: 'confirmed' as const,
  playerName: 'Athlete A',
  baseTotalScore: 630.1,
  totalScore: 630.1,
  classificationCode: null,
};

const decision: ScoringDecisionDto = {
  id: 'decision',
  eventId: 'event',
  participantId: 'participant',
  relayNumber: 1,
  resultScope: 'QUALIFICATION',
  resultIdAtDecision: 'result',
  sourceCompetitionId: null,
  type: 'WARNING',
  applicationPolicy: 'NONE',
  pointsX10: null,
  seriesIndex: null,
  shotIndex: null,
  classificationCode: null,
  ruleReference: '6.14.6',
  incidentReportNumber: null,
  publicRemark: 'Warning for late shot',
  internalNote: null,
  officialName: 'Jury A',
  decidedAt: '2026-09-09T10:00:00.000Z',
  reversesDecisionId: null,
  active: true,
};

function renderPanel() {
  return render(
    <ScoringDecisionPanel result={result} resultScope="QUALIFICATION" onClose={() => {}} onChanged={() => {}} />,
  );
}

describe('ScoringDecisionPanel', () => {
  it('shows a failed load as its message or the fallback text', async () => {
    vi.mocked(scoringDecisionsService.listByResult).mockResolvedValueOnce(fail('Result not found'));
    const { unmount } = renderPanel();
    expect(await screen.findByText('Result not found')).toBeVisible();
    unmount();

    vi.mocked(scoringDecisionsService.listByResult).mockRejectedValueOnce('offline');
    renderPanel();
    expect(await screen.findByText('Failed to load scoring decisions')).toBeVisible();
  });

  it('shows a failed decision as its message or the fallback text', async () => {
    vi.mocked(scoringDecisionsService.listByResult).mockResolvedValue(ok({ decisions: [] }));
    vi.mocked(scoringDecisionsService.add)
      .mockResolvedValueOnce(fail('The result changed'))
      .mockRejectedValueOnce('offline');
    renderPanel();
    fireEvent.change(await screen.findByLabelText('Public result-list remark'), { target: { value: 'Deduction' } });
    fireEvent.change(screen.getByLabelText('Official / jury member'), { target: { value: 'Jury A' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Add scoring decision' }));
    expect(await screen.findByText('The result changed')).toBeVisible();
    expect(screen.getByLabelText('Public result-list remark')).toHaveValue('Deduction');
    fireEvent.submit(screen.getByRole('form', { name: 'Add scoring decision' }));
    expect(await screen.findByText('Failed to append scoring decision')).toBeVisible();
  });

  it('shows a failed revocation as its message or the fallback text', async () => {
    vi.mocked(scoringDecisionsService.listByResult).mockResolvedValue(ok({ decisions: [decision] }));
    vi.mocked(scoringDecisionsService.revoke)
      .mockResolvedValueOnce(fail('The decision was already revoked'))
      .mockRejectedValueOnce('offline');
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    fireEvent.change(screen.getByLabelText('Revocation reason'), { target: { value: 'Entered in error' } });
    fireEvent.change(screen.getByLabelText('Official / jury member'), { target: { value: 'Jury A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append revocation' }));
    expect(await screen.findByText('The decision was already revoked')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Append revocation' }));
    expect(await screen.findByText('Failed to revoke scoring decision')).toBeVisible();
  });
});

describe('ScoringDecisionPanel commands', () => {
  const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const submit = () => fireEvent.submit(screen.getByRole('form', { name: 'Add scoring decision' }));

  it('retries a failed aggregate deduction with the same decision ID and drafts a new one after a change', async () => {
    vi.mocked(scoringDecisionsService.listByResult)
      .mockReset()
      .mockResolvedValue(ok({ decisions: [] }));
    vi.mocked(scoringDecisionsService.add)
      .mockReset()
      .mockResolvedValueOnce(fail('Offline'))
      .mockResolvedValueOnce(fail('Offline'))
      .mockResolvedValueOnce(fail('Offline'))
      .mockResolvedValueOnce(ok(decision));
    const onChanged = vi.fn();
    render(
      <ScoringDecisionPanel result={result} resultScope="QUALIFICATION" onClose={() => {}} onChanged={onChanged} />,
    );
    await screen.findByText('No manual scoring decisions.');
    enter('Application', 'RESULT_TOTAL');
    expect(screen.getByLabelText('ISSF rule reference')).toHaveValue('');
    expect(screen.getByLabelText('Points')).toHaveValue(null);
    expect(screen.queryByLabelText('Series #')).toBeNull();
    enter('Points', '1.5');
    enter('ISSF rule reference', '6.12.3');
    enter('Public result-list remark', 'Late start');
    enter('Internal note', 'Clock checked');
    enter('Official / jury member', 'Jury A');
    submit();
    expect(await screen.findByText('Offline')).toBeVisible();
    submit();
    await waitFor(() => expect(scoringDecisionsService.add).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(scoringDecisionsService.add).mock.calls.map(([payload]) => payload);
    expect(first).toEqual({
      resultId: 'result',
      resultScope: 'QUALIFICATION',
      type: 'DEDUCTION',
      applicationPolicy: 'RESULT_TOTAL',
      ruleReference: '6.12.3',
      publicRemark: 'Late start',
      officialName: 'Jury A',
      internalNote: 'Clock checked',
      pointsX10: 15,
      decisionId: expect.any(String),
    });
    expect(second).toEqual(first);
    await screen.findByRole('button', { name: 'Append decision' });
    enter('Points', '2.5');
    submit();
    await waitFor(() => expect(scoringDecisionsService.add).toHaveBeenCalledTimes(3));
    const third = vi.mocked(scoringDecisionsService.add).mock.calls[2]![0];
    expect(third.decisionId).not.toBe(first!.decisionId);
    await screen.findByRole('button', { name: 'Append decision' });
    submit();
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(vi.mocked(scoringDecisionsService.add).mock.calls[3]![0].decisionId).toBe(third.decisionId);
    expect(screen.getByLabelText('Public result-list remark')).toHaveValue('');
    expect(screen.getByLabelText('Internal note')).toHaveValue('');
    expect(screen.getByLabelText('Official / jury member')).toHaveValue('Jury A');
    expect(scoringDecisionsService.listByResult).toHaveBeenCalledTimes(2);
  });

  it('keeps an edited rule reference when the deduction becomes an aggregate one', async () => {
    vi.mocked(scoringDecisionsService.listByResult)
      .mockReset()
      .mockResolvedValue(ok({ decisions: [] }));
    render(<ScoringDecisionPanel result={result} resultScope="FINAL" onClose={() => {}} onChanged={() => {}} />);
    await screen.findByText('No manual scoring decisions.');
    expect(screen.getByLabelText('ISSF rule reference')).toHaveValue('6.17 / 6.14.6');
    enter('ISSF rule reference', '6.17');
    enter('Points', '3');
    enter('Application', 'SERIES_TOTAL');
    expect(screen.getByLabelText('ISSF rule reference')).toHaveValue('6.17');
    expect(screen.getByLabelText('Points')).toHaveValue(3);
    expect(screen.getByLabelText('Series #')).toBeVisible();
    expect(screen.queryByLabelText('Absolute shot #')).toBeNull();
  });

  it('offers only shot deductions while the result is in progress', async () => {
    vi.mocked(scoringDecisionsService.listByResult)
      .mockReset()
      .mockResolvedValue(ok({ decisions: [] }));
    render(
      <ScoringDecisionPanel
        result={{ ...result, status: 'in_progress' }}
        resultScope="QUALIFICATION"
        onClose={() => {}}
        onChanged={() => {}}
      />,
    );
    await screen.findByText('No manual scoring decisions.');
    expect(
      Array.from((screen.getByLabelText('Application') as HTMLSelectElement).options).map((option) => option.value),
    ).toEqual(['LOWEST_SHOT_IN_SERIES', 'SPECIFIC_SHOT']);
  });

  it('appends a shot decision for the entered series and shot', async () => {
    vi.mocked(scoringDecisionsService.listByResult)
      .mockReset()
      .mockResolvedValue(ok({ decisions: [] }));
    vi.mocked(scoringDecisionsService.add).mockReset().mockResolvedValue(ok(decision));
    renderPanel();
    await screen.findByText('No manual scoring decisions.');
    enter('Decision', 'ANNUL_SHOT');
    expect(screen.queryByLabelText('Points')).toBeNull();
    enter('Series #', '2');
    enter('Absolute shot #', '14');
    enter('Incident report #', 'IR-4');
    enter('Public result-list remark', 'Crossfire');
    enter('Official / jury member', 'Jury A');
    submit();
    await waitFor(() => expect(scoringDecisionsService.add).toHaveBeenCalled());
    expect(vi.mocked(scoringDecisionsService.add).mock.calls[0]![0]).toEqual({
      resultId: 'result',
      resultScope: 'QUALIFICATION',
      type: 'ANNUL_SHOT',
      applicationPolicy: 'SPECIFIC_SHOT',
      ruleReference: '6.14.6 / 6.14.7',
      publicRemark: 'Crossfire',
      officialName: 'Jury A',
      incidentReportNumber: 'IR-4',
      seriesIndex: 1,
      shotIndex: 13,
    });
  });

  it('revokes a decision with the shared attribution and reloads the history', async () => {
    vi.mocked(scoringDecisionsService.listByResult)
      .mockReset()
      .mockResolvedValueOnce(ok({ decisions: [decision] }))
      .mockResolvedValue(ok({ decisions: [{ ...decision, active: false }] }));
    vi.mocked(scoringDecisionsService.revoke).mockReset().mockResolvedValue(ok(decision));
    const onChanged = vi.fn();
    render(
      <ScoringDecisionPanel result={result} resultScope="QUALIFICATION" onClose={() => {}} onChanged={onChanged} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(screen.getByRole('button', { name: 'Append revocation' })).toBeDisabled();
    enter('Revocation reason', 'Entered in error');
    enter('Official / jury member', 'Jury A');
    enter('Incident report #', 'IR-9');
    fireEvent.click(screen.getByRole('button', { name: 'Append revocation' }));
    expect(await screen.findByText('Revoked')).toBeVisible();
    expect(scoringDecisionsService.revoke).toHaveBeenCalledWith({
      decisionId: 'decision',
      ruleReference: '6.14.6 / 6.14.7',
      reason: 'Entered in error',
      officialName: 'Jury A',
      incidentReportNumber: 'IR-9',
    });
    expect(screen.queryByLabelText('Revocation reason')).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});
