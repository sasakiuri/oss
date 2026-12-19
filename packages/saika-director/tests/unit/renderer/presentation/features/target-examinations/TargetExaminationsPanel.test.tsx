import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TargetExaminationsPanel } from '@/renderer/presentation/features/target-examinations';
import type { TargetExaminationCaseDto } from '@/shared/ipc/contracts';

import { CASE_ID, COMPETITION_ID, EVENT_ID, LANE_ID, caseFixture, deferred } from './fixtures';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

const { listAll, listByScope, create, linkScope, addEvidence, appendEntry } = vi.hoisted(() => ({
  listAll: vi.fn(),
  listByScope: vi.fn(),
  create: vi.fn(),
  linkScope: vi.fn(),
  addEvidence: vi.fn(),
  appendEntry: vi.fn(),
}));

vi.mock('@/renderer/services', () => ({
  targetExaminationsService: { listAll, listByScope, create, linkScope, addEvidence, appendEntry },
}));

describe('TargetExaminationsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listByScope.mockResolvedValue(ok([caseFixture()]));
    listAll.mockResolvedValue(ok([caseFixture()]));
    create.mockResolvedValue(ok(caseFixture()));
    linkScope.mockResolvedValue(ok(caseFixture()));
    addEvidence.mockResolvedValue(ok(caseFixture()));
    appendEntry.mockResolvedValue(ok(caseFixture({ evidenceHoldActive: false })));
  });

  it('shows an active hold and records explicit release authorization', async () => {
    render(
      <TargetExaminationsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        additionalScopes={[{ scopeType: 'EVENT', scopeId: EVENT_ID }]}
      />,
    );

    expect((await screen.findAllByText('Expected shot was not shown')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Hold active').length).toBeGreaterThan(0);
    expect(screen.getByText(/recording a decision does not change scores/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Record action' }));
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'HOLD_RELEASED' } });
    fireEvent.change(screen.getByLabelText('Statement / authorization'), {
      target: { value: 'RTS Jury authorized CLEAR LOG after all evidence was secured.' },
    });
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'RTS Jury A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append action' }));

    await waitFor(() =>
      expect(appendEntry).toHaveBeenCalledWith({
        caseId: CASE_ID,
        type: 'HOLD_RELEASED',
        statement: 'RTS Jury authorized CLEAR LOG after all evidence was secured.',
        officialName: 'RTS Jury A',
        ruleReference: 'ISSF 6.10.8.3',
      }),
    );
  });

  it.each([
    [
      { status: 'OPEN', evidenceHoldActive: true },
      ['Note', 'Jury / RTS decision', 'Release evidence hold', 'Void case'],
      true,
    ],
    [
      { status: 'OPEN', evidenceHoldActive: false },
      ['Note', 'Jury / RTS decision', 'Reinstate evidence hold', 'Close case', 'Void case'],
      true,
    ],
    [{ status: 'CLOSED', evidenceHoldActive: false }, ['Reopen case and reinstate hold', 'Void case'], false],
  ] as const)('offers the actions and evidence import of a %j case', async (state, labels, evidenceOpen) => {
    listByScope.mockResolvedValue(ok([caseFixture(state)]));
    render(<TargetExaminationsPanel primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Record action' }));
    const action = screen.getByLabelText('Action') as HTMLSelectElement;
    expect([...action.options].map((option) => option.textContent)).toEqual(labels);
    expect(screen.getByRole('button', { name: 'Add evidence' }).hasAttribute('disabled')).toBe(!evidenceOpen);
  });

  it('offers no action on a void case', async () => {
    listByScope.mockResolvedValue(ok([caseFixture({ status: 'VOID', evidenceHoldActive: false })]));
    render(<TargetExaminationsPanel primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }} />);

    expect((await screen.findAllByText('Void')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Record action' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add evidence' })).not.toBeInTheDocument();
  });

  it('opens a Lane case with independent competition and event scope links', async () => {
    listByScope.mockResolvedValueOnce(ok([]));
    render(
      <TargetExaminationsPanel
        primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }}
        additionalScopes={[{ scopeType: 'EVENT', scopeId: EVENT_ID }]}
        defaultLaneId={LANE_ID}
        lanes={[{ laneId: LANE_ID, label: 'Firing point 12 · Lane 12', firingPointNumber: 12 }]}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Open case' }));
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'No shot on monitor' } });
    fireEvent.change(screen.getByLabelText('Observed facts'), { target: { value: 'Athlete reported one shot.' } });
    fireEvent.change(screen.getByLabelText('Opened by'), { target: { value: 'RTS Officer B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open case and hold data' }));

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          scopes: [
            { scopeType: 'COMPETITION', scopeId: COMPETITION_ID },
            { scopeType: 'EVENT', scopeId: EVENT_ID },
          ],
          issueKind: 'NO_SHOT_INDICATION',
          laneId: LANE_ID,
          firingPointNumber: 12,
          summary: 'No shot on monitor',
          details: 'Athlete reported one shot.',
          ruleReferences: 'ISSF 6.10.8, 6.10.9.3',
          openedBy: 'RTS Officer B',
        }),
      ),
    );
  });

  it('reloads the cases on a refresh signal and keeps the open case draft and the selection', async () => {
    const second = caseFixture({ id: 'second-case', summary: 'Second examination', status: 'CLOSED' });
    listByScope.mockResolvedValue(ok([caseFixture(), second]));
    const scope = { scopeType: 'COMPETITION', scopeId: COMPETITION_ID } as const;
    const { rerender } = render(<TargetExaminationsPanel primaryScope={scope} refreshSignal={0} />);
    fireEvent.click(await screen.findByRole('button', { name: /Second examination/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open case' }));
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Draft before the inbox opened a case' } });

    rerender(<TargetExaminationsPanel primaryScope={scope} refreshSignal={1} />);

    await waitFor(() => expect(listByScope).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('Summary')).toHaveValue('Draft before the inbox opened a case');
    expect(screen.getByRole('button', { name: /Second examination/ })).toHaveClass('bg-vscode-highlight');
  });

  it('keeps completed competition cases accessible from the global archive', async () => {
    render(<TargetExaminationsPanel />);

    expect((await screen.findAllByText('Expected shot was not shown')).length).toBeGreaterThan(0);
    expect(listAll).toHaveBeenCalledOnce();
    expect(listByScope).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Open case' })).not.toBeInTheDocument();
  });
  it.each(['action', 'evidence'] as const)('does not carry an %s draft to another case', async (kind) => {
    const second = caseFixture({ id: '66666666-6666-4666-8666-666666666666', summary: 'Second case' });
    listByScope.mockResolvedValue(ok([second, caseFixture()]));
    render(<TargetExaminationsPanel primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }} />);
    await screen.findByRole('heading', { name: 'Expected shot was not shown' });
    const button = kind === 'action' ? 'Record action' : 'Add evidence';
    const field = kind === 'action' ? 'Statement / authorization' : 'Description';
    fireEvent.click(screen.getByRole('button', { name: button }));
    fireEvent.change(screen.getByLabelText(field), { target: { value: 'Facts for the first case only' } });

    fireEvent.click(screen.getByRole('button', { name: /Second case/ }));

    expect(screen.queryByLabelText(field)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(screen.getByLabelText(field)).toHaveValue('');
  });

  it('keeps the newly created case when the initial list completes late', async () => {
    const initial = deferred<{ success: true; data: TargetExaminationCaseDto[] }>();
    listByScope.mockReturnValueOnce(initial.promise);
    render(<TargetExaminationsPanel primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open case' }));
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'New examination' } });
    fireEvent.change(screen.getByLabelText('Observed facts'), { target: { value: 'Monitor did not update.' } });
    fireEvent.change(screen.getByLabelText('Opened by'), { target: { value: 'RTS Officer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open case and hold data' }));
    await screen.findByRole('heading', { name: 'Expected shot was not shown' });

    await act(async () => initial.resolve(ok([])));

    expect(screen.getByRole('heading', { name: 'Expected shot was not shown' })).toBeInTheDocument();
  });
  it('keeps the newly selected case after an action for the previous case completes', async () => {
    const second = caseFixture({ id: '66666666-6666-4666-8666-666666666666', summary: 'Second case' });
    listByScope.mockResolvedValue(ok([second, caseFixture()]));
    const pending = deferred<{ success: true; data: TargetExaminationCaseDto }>();
    appendEntry.mockReturnValueOnce(pending.promise);
    render(<TargetExaminationsPanel primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }} />);
    await screen.findByRole('heading', { name: 'Expected shot was not shown' });
    fireEvent.click(screen.getByRole('button', { name: 'Record action' }));
    fireEvent.change(screen.getByLabelText('Statement / authorization'), { target: { value: 'First case note' } });
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'RTS Officer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append action' }));
    fireEvent.click(screen.getByRole('button', { name: /Second case/ }));

    await act(async () => pending.resolve(ok(caseFixture())));

    expect(appendEntry).toHaveBeenCalledWith(
      expect.objectContaining({ caseId: CASE_ID, statement: 'First case note' }),
    );
    expect(screen.getByRole('heading', { name: 'Second case' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Record action' }));
    expect(screen.getByLabelText('Statement / authorization')).toHaveValue('');
  });

  it('submits the displayed action when a lost reply removes HOLD_RELEASED', async () => {
    appendEntry.mockResolvedValueOnce(fail('Reply lost'));
    render(<TargetExaminationsPanel primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Record action' }));
    listByScope.mockResolvedValue(ok([caseFixture({ evidenceHoldActive: false })]));
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'HOLD_RELEASED' } });
    expect(screen.getByLabelText('Action')).toHaveValue('HOLD_RELEASED');
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Official' } });
    fireEvent.change(screen.getByLabelText('Statement / authorization'), { target: { value: 'Original statement' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append action' }));
    await screen.findByText('Reply lost');
    await waitFor(() => expect(screen.getByLabelText('Action')).toHaveValue('NOTE'));
    const statement = screen.getByLabelText<HTMLTextAreaElement>('Statement / authorization').value;
    const rule = screen.getByLabelText<HTMLInputElement>('Rule reference').value;
    const warning = screen.queryByText(/This authorizes Lane removal/);
    fireEvent.change(screen.getByLabelText('Statement / authorization'), { target: { value: 'New statement' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append action' }));
    await waitFor(() => expect(appendEntry).toHaveBeenCalledTimes(2));
    expect(appendEntry).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'NOTE', statement: 'New statement' }));
    expect(statement).toBe('');
    expect(rule).toBe('');
    expect(warning).toBeNull();
  });

  it('closes the entry form when a lost reply reloads a void record', async () => {
    appendEntry.mockResolvedValueOnce(fail('Reply lost'));
    render(<TargetExaminationsPanel primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Record action' }));
    listByScope.mockResolvedValue(ok([caseFixture({ status: 'VOID', evidenceHoldActive: false })]));
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'VOID' } });
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'Official' } });
    fireEvent.change(screen.getByLabelText('Statement / authorization'), { target: { value: 'Duplicate' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append action' }));
    expect(await screen.findByText('Reply lost')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Record action' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Append action' })).toBeNull();
  });

  it('retains an action draft when its command fails so the official can retry', async () => {
    appendEntry.mockResolvedValueOnce(fail('Unable to append action'));
    render(<TargetExaminationsPanel primaryScope={{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }} />);
    await screen.findByRole('heading', { name: 'Expected shot was not shown' });
    fireEvent.click(screen.getByRole('button', { name: 'Record action' }));
    fireEvent.change(screen.getByLabelText('Statement / authorization'), { target: { value: 'Retain this note' } });
    fireEvent.change(screen.getByLabelText('Official name'), { target: { value: 'RTS Officer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append action' }));

    await screen.findByText('Unable to append action');

    expect(screen.getByLabelText('Statement / authorization')).toHaveValue('Retain this note');
    expect(screen.getByRole('button', { name: 'Append action' })).toBeEnabled();
  });
});
