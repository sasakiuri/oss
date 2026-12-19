import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MalfunctionScoreApplicationPanel } from '@/renderer/presentation/features/qualification-malfunctions/MalfunctionScoreApplicationPanel';
import type {
  MalfunctionScoreSheetDto,
  MalfunctionScoreApplicationPreviewDto,
  MalfunctionScoreApplicationRequestDto,
  MalfunctionScoreApplicationHistoryDto,
} from '@/shared/ipc/contracts';
import { malfunctionScoreApplicationsService, qualificationMalfunctionsService } from '@/renderer/services';
import { malfunctionCase } from '../../../../../helpers/renderer/qualificationMalfunction';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const api = vi.mocked(malfunctionScoreApplicationsService);
const getById = vi.mocked(qualificationMalfunctionsService.getById);
const value = malfunctionCase({
  status: 'EXECUTED',
  seriesIndex: 11,
  seriesShotLimit: 5,
  stageId: 'STAGE_2',
  stageIndex: 2,
});
const recordedAt = '2026-09-04T02:00:00Z';
const official = {
  officialName: 'Previous RTS',
  statement: 'Original application',
  officialRole: 'RTS_OFFICER' as const,
};
const shotsX10 = [90, 80, 90, 70, 100];
const sheet: MalfunctionScoreSheetDto = {
  id: 'sheet',
  version: 1,
  recordedAt,
  digest: 'b'.repeat(64),
  input: { caseId: value.id, original: [], recovery: [], ...official },
  context: {
    competitionId: value.competitionId,
    eventId: value.eventId,
    participantId: value.participantId,
    athleteName: value.participantNameSnapshot,
    startNumber: value.startNumberSnapshot,
    laneId: value.laneId,
    laneChannel: value.laneChannelSnapshot,
    stageIndex: value.stageIndex,
    seriesIndex: value.seriesIndex,
    rulePackIdentity: null,
  },
  calculation: {
    form: 'RFPM',
    totalX10: 430,
    ruleReference: '8.9.4.5',
    authorizationId: 'authorization',
    executionEntryId: 'entry',
    executionArtifactId: 'artifact',
    combination: 'LOWEST_PER_TARGET',
    countedShots: shotsX10.map((scoreX10, index) => ({
      scoreX10,
      shotId: `shot-${index}`,
      row: 'REPEAT',
      targetIndex: index,
      addedZero: false,
    })),
    discardedShotIds: [],
    addedZeros: [],
  },
};
function preview(request: MalfunctionScoreApplicationRequestDto): MalfunctionScoreApplicationPreviewDto {
  const sourceDigest = 'c'.repeat(64);
  const seriesIndex = sheet.context.seriesIndex;
  return {
    request,
    caseId: value.id,
    eventId: value.eventId,
    participantId: value.participantId,
    relayNumber: value.relayNumberSnapshot,
    seriesIndex,
    resultId: 'result',
    sourceDigest,
    sheetDigest: sheet.digest,
    originalScoresX10: [90, 100, 0, 0, 0],
    digest: 'a'.repeat(64),
    replacement: {
      sourceDigest,
      seriesIndex,
      shotsX10,
      publicRemark: '',
      rankingShots: sheet.calculation.countedShots.map(({ shotId, scoreX10 }, i) => ({
        shotId,
        ringScore: scoreX10 / 10,
        decimalScore: null,
        innerTen: request.innerTens[i] ?? false,
        seriesIndex,
      })),
    },
  };
}
const previous: MalfunctionScoreApplicationHistoryDto = {
  application: {
    ...preview({ sheetId: sheet.id, innerTens: [false, false, false, false, true], ...official }),
    id: 'application',
    recordedAt,
  },
  withdrawal: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  api.list.mockResolvedValue(ok([]));
  api.preview.mockImplementation(async (request) => ok(preview(request)));
  api.apply.mockImplementation(async ({ id, request }) => ok({ ...preview(request), id, recordedAt }));
  api.withdraw.mockImplementation(async (input) => ok({ ...input, recordedAt }));
  getById.mockResolvedValue(ok({ ...value, status: 'SETTLED' }));
});
function identify() {
  fireEvent.change(screen.getByLabelText('Applying official'), { target: { value: 'RTS' } });
  fireEvent.change(screen.getByLabelText('Application or withdrawal statement'), {
    target: { value: 'Confirmed source evidence' },
  });
}
describe('Malfunction score application UI', () => {
  it('requires explicit ten classification and a reviewed preview before changing the score', async () => {
    const changed = vi.fn();
    render(<MalfunctionScoreApplicationPanel value={value} sheets={[sheet]} disabled={false} onChanged={changed} />);
    expect(api.list).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Review score applications'));
    identify();
    fireEvent.click(screen.getByText('Preview Director score change'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Confirm every counted ten');
    expect(api.preview).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Counted position 5/), { target: { value: 'INNER' } });
    fireEvent.click(screen.getByText('Preview Director score change'));
    await screen.findByText(/Series 12: original/);
    expect(api.apply).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Application or withdrawal statement'), {
      target: { value: 'Rechecked evidence' },
    });
    expect(screen.queryByText('Confirm evidence and apply to Director result')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Preview Director score change'));
    fireEvent.click(await screen.findByText('Confirm evidence and apply to Director result'));
    await waitFor(() => expect(changed).toHaveBeenCalledWith(expect.objectContaining({ status: 'SETTLED' })));
    expect(api.apply).toHaveBeenCalledWith(
      expect.objectContaining({
        confirmed: true,
        expectedDigest: 'a'.repeat(64),
        request: expect.objectContaining({
          innerTens: [false, false, false, false, true],
          statement: 'Rechecked evidence',
        }),
      }),
    );
  });

  it('requires an official withdrawal statement and binds withdrawal to the saved application', async () => {
    api.list.mockResolvedValue(ok([previous]));
    render(
      <MalfunctionScoreApplicationPanel
        value={{ ...value, status: 'SETTLED' }}
        sheets={[sheet]}
        disabled={false}
        onChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('Review score applications'));
    const withdraw = await screen.findByText('Withdraw and reopen scoring');
    expect(withdraw).toBeDisabled();
    identify();
    fireEvent.click(withdraw);
    await waitFor(() =>
      expect(api.withdraw).toHaveBeenCalledWith(
        expect.objectContaining({
          applicationId: 'application',
          officialName: 'RTS',
          statement: 'Confirmed source evidence',
        }),
      ),
    );
  });

  it('shows a failed load, preview and application as the response message', async () => {
    api.list.mockResolvedValueOnce(fail('Applications are unavailable'));
    api.preview.mockResolvedValueOnce(fail('The calculation was superseded'));
    api.apply.mockResolvedValue(fail('The Director result changed'));
    const changed = vi.fn();
    render(<MalfunctionScoreApplicationPanel value={value} sheets={[sheet]} disabled={false} onChanged={changed} />);
    fireEvent.click(screen.getByText('Review score applications'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Applications are unavailable$/);

    identify();
    fireEvent.change(screen.getByLabelText(/Counted position 5/), { target: { value: 'ORDINARY' } });
    fireEvent.click(screen.getByText('Preview Director score change'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^The calculation was superseded$/));

    fireEvent.click(screen.getByText('Preview Director score change'));
    fireEvent.click(await screen.findByText('Confirm evidence and apply to Director result'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^The Director result changed$/));
    expect(getById).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  it('shows a failed case reload after an application and a rejected preview as text', async () => {
    getById.mockResolvedValue(fail('Case not found'));
    const changed = vi.fn();
    render(<MalfunctionScoreApplicationPanel value={value} sheets={[sheet]} disabled={false} onChanged={changed} />);
    fireEvent.click(screen.getByText('Review score applications'));
    identify();
    fireEvent.change(screen.getByLabelText(/Counted position 5/), { target: { value: 'ORDINARY' } });
    api.preview.mockRejectedValueOnce('Preview service offline');
    fireEvent.click(screen.getByText('Preview Director score change'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Preview service offline$/);

    fireEvent.click(screen.getByText('Preview Director score change'));
    fireEvent.click(await screen.findByText('Confirm evidence and apply to Director result'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^Case not found$/));
    expect(api.apply).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
  });

  it('shows a failed withdrawal as the response message', async () => {
    api.list.mockResolvedValue(ok([previous]));
    api.withdraw.mockResolvedValue(fail('The application was already withdrawn'));
    render(
      <MalfunctionScoreApplicationPanel
        value={{ ...value, status: 'SETTLED' }}
        sheets={[sheet]}
        disabled={false}
        onChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('Review score applications'));
    const withdraw = await screen.findByText('Withdraw and reopen scoring');
    identify();
    fireEvent.click(withdraw);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^The application was already withdrawn$/);
    expect(getById).not.toHaveBeenCalled();
  });
});
