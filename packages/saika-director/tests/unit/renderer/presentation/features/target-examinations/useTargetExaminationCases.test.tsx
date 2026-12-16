import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTargetExaminationCases } from '@/renderer/presentation/features/target-examinations/useTargetExaminationCases';
import type { TargetExaminationCaseDto, CaseScopePayload } from '@/shared/ipc/contracts';

import { CASE_ID, COMPETITION_ID, caseFixture } from './fixtures';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

const service = vi.hoisted(() => ({
  listAll: vi.fn(),
  listByScope: vi.fn(),
  create: vi.fn(),
  addEvidence: vi.fn(),
  appendEntry: vi.fn(),
  linkScope: vi.fn(),
}));
vi.mock('@/renderer/services', () => ({ targetExaminationsService: service }));
const { listAll, listByScope, appendEntry } = service;

const response = (...data: TargetExaminationCaseDto[]) => ({ success: true as const, data });
const scope: CaseScopePayload = { scopeType: 'COMPETITION', scopeId: COMPETITION_ID };
const entry = { caseId: CASE_ID, type: 'NOTE' as const, statement: 'Examined records', officialName: 'RTS Officer' };

beforeEach(() => {
  vi.resetAllMocks();
  listAll.mockResolvedValue(response());
  listByScope.mockResolvedValue(response());
});

// The workspace lifetime, selection and command recovery are tested with useCaseWorkspace.
describe('useTargetExaminationCases', () => {
  it('lists every case without a scope and the scope cases with one', async () => {
    const { result, rerender } = renderHook(
      ({ withScope }) => useTargetExaminationCases(withScope ? scope : undefined),
      {
        initialProps: { withScope: false },
      },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    rerender({ withScope: true });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(listAll).toHaveBeenCalledTimes(1);
    expect(listByScope).toHaveBeenCalledExactlyOnceWith(scope);
  });

  it('selects the newest open case by default', async () => {
    listAll.mockResolvedValue(
      response(
        caseFixture({ id: 'older-open', summary: 'Older open', status: 'OPEN' }),
        caseFixture({ id: 'newer-open', summary: 'Newer open', status: 'OPEN' }),
        caseFixture({ id: 'closed', summary: 'Closed', status: 'CLOSED' }),
        caseFixture({ id: 'void', summary: 'Void', status: 'VOID' }),
      ),
    );
    const { result } = renderHook(() => useTargetExaminationCases());
    await waitFor(() => expect(result.current.selectedCaseId).toBe('newer-open'));
  });

  it('selects the newest case by default when no case is open', async () => {
    listAll.mockResolvedValue(
      response(
        caseFixture({ id: 'closed', summary: 'Closed', status: 'CLOSED' }),
        caseFixture({ id: 'void', summary: 'Void', status: 'VOID' }),
      ),
    );
    const { result } = renderHook(() => useTargetExaminationCases());
    await waitFor(() => expect(result.current.selectedCaseId).toBe('void'));
  });

  it('counts the cases whose evidence hold is active', async () => {
    listAll.mockResolvedValue(
      response(
        caseFixture({ id: 'held', evidenceHoldActive: true }),
        caseFixture({ id: 'released', evidenceHoldActive: false }),
      ),
    );
    const { result } = renderHook(() => useTargetExaminationCases());
    await waitFor(() => expect(result.current.activeHolds).toBe(1));
  });

  it.each(['create', 'addEvidence', 'appendEntry', 'linkScope'] as const)(
    'sends %s to the service and reloads the cases',
    async (command) => {
      const { result } = renderHook(() => useTargetExaminationCases());
      await waitFor(() => expect(result.current.loading).toBe(false));
      const input = { caseId: CASE_ID };
      service[command].mockResolvedValueOnce(ok(caseFixture()));
      await act(async () => {
        expect(await (result.current.commands[command] as (value: unknown) => Promise<boolean>)(input)).toBe(true);
      });
      expect(service[command]).toHaveBeenCalledExactlyOnceWith(input);
      expect(listAll).toHaveBeenCalledTimes(2);
    },
  );

  it('shows the message of a failed command response', async () => {
    const { result } = renderHook(() => useTargetExaminationCases());
    await waitFor(() => expect(result.current.loading).toBe(false));
    appendEntry.mockResolvedValueOnce(fail('Case is closed'));
    await act(async () => {
      expect(await result.current.commands.appendEntry(entry)).toBe(false);
    });
    expect(result.current.error).toBe('Case is closed');
  });

  it('shows the message of a failed load response', async () => {
    listAll.mockResolvedValueOnce(fail('Ledger unavailable'));
    const { result } = renderHook(() => useTargetExaminationCases());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('Ledger unavailable');
  });

  it('shows the load fallback text when the query rejects with a non-error value', async () => {
    listAll.mockRejectedValueOnce('bridge closed');
    const { result } = renderHook(() => useTargetExaminationCases());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('Failed to load examinations');
  });

  it('shows the command fallback text when a command rejects with a non-error value', async () => {
    const { result } = renderHook(() => useTargetExaminationCases());
    await waitFor(() => expect(result.current.loading).toBe(false));
    appendEntry.mockRejectedValueOnce('bridge closed');
    await act(async () => {
      expect(await result.current.commands.appendEntry(entry)).toBe(false);
    });
    expect(result.current.error).toBe('Failed to update the target examination');
  });
});
