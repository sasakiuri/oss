import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useRangeInterruptionCases } from '@/renderer/presentation/features/range-interruptions/useRangeInterruptionCases';
import { rangeInterruptionsService } from '@/renderer/services';
import type { CaseScopePayload, RangeInterruptionCaseDto } from '@/shared/ipc/contracts';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';
import { fixture } from './fixtures';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const service = vi.mocked(rangeInterruptionsService);
const { listAll, listByScope } = service;

const response = (...data: RangeInterruptionCaseDto[]) => ok(data);
const scope: CaseScopePayload = { scopeType: 'COMPETITION', scopeId: '11111111-1111-4111-8111-111111111111' };

beforeEach(() => {
  vi.resetAllMocks();
  listAll.mockResolvedValue(response());
  listByScope.mockResolvedValue(response());
});

// The workspace lifetime, selection and command recovery are tested with useCaseWorkspace.
describe('useRangeInterruptionCases', () => {
  it('lists every record without a scope and the scope records with one', async () => {
    const { result, rerender } = renderHook(
      ({ withScope }) => useRangeInterruptionCases(withScope ? scope : undefined),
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

  it('selects the newest record that is neither closed nor void by default', async () => {
    listAll.mockResolvedValue(
      response(
        fixture({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', summary: 'Older ended', status: 'ENDED' }),
        fixture({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', summary: 'Newer granted', status: 'GRANTED' }),
        fixture({ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', summary: 'Closed', status: 'CLOSED' }),
        fixture({ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', summary: 'Void', status: 'VOID' }),
      ),
    );
    const { result } = renderHook(() => useRangeInterruptionCases());
    await waitFor(() => expect(result.current.selectedCase?.summary).toBe('Newer granted'));
  });

  it('selects the newest record by default when every record is closed or void', async () => {
    listAll.mockResolvedValue(
      response(
        fixture({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', summary: 'Closed', status: 'CLOSED' }),
        fixture({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', summary: 'Void', status: 'VOID' }),
      ),
    );
    const { result } = renderHook(() => useRangeInterruptionCases());
    await waitFor(() => expect(result.current.selectedCase?.summary).toBe('Void'));
  });

  it('counts the records whose data hold is active', async () => {
    listAll.mockResolvedValue(
      response(
        fixture({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', dataHoldActive: true }),
        fixture({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', dataHoldActive: false }),
      ),
    );
    const { result } = renderHook(() => useRangeInterruptionCases());
    await waitFor(() => expect(result.current.activeHolds).toBe(1));
  });

  it.each([
    ['create', 'create'],
    ['appendEntry', 'appendEntry'],
    ['linkScope', 'linkScope'],
    ['recordTargetRecovery', 'recordTargetRecovery'],
    ['recordQualificationDecision', 'recordQualificationTimedTargetRecoveryDecision'],
    ['startQualificationRecovery', 'startQualificationRecoveryExecution'],
    ['cancelQualificationRecovery', 'cancelQualificationRecoveryExecution'],
    ['adjudicateQualificationRecovery', 'adjudicateQualificationRecoveryExecution'],
    ['applyQualificationSettlement', 'applyQualificationRecoverySettlement'],
    ['applyLaneCommand', 'applyLaneCommand'],
    ['applyRangeCommand', 'applyRangeCommand'],
  ] as const)('sends %s through %s and reloads the records', async (command, method) => {
    const { result } = renderHook(() => useRangeInterruptionCases());
    await waitFor(() => expect(result.current.loading).toBe(false));
    const input = { caseId: fixture().id };
    service[method].mockResolvedValueOnce(ok(fixture()));
    await act(async () => {
      expect(await (result.current.commands[command] as (value: unknown) => Promise<boolean>)(input)).toBe(true);
    });
    expect(service[method]).toHaveBeenCalledExactlyOnceWith(input);
    expect(listAll).toHaveBeenCalledTimes(2);
  });

  it('shows the message of a failed load response', async () => {
    listAll.mockResolvedValueOnce(fail('Ledger unavailable'));
    const { result } = renderHook(() => useRangeInterruptionCases());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('Ledger unavailable');
  });

  it('shows the load fallback text when the query rejects with a non-error value', async () => {
    listAll.mockRejectedValueOnce('bridge closed');
    const { result } = renderHook(() => useRangeInterruptionCases());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe('Failed to load range interruptions');
  });

  it('shows the command fallback text when a command rejects with a non-error value', async () => {
    const { result } = renderHook(() => useRangeInterruptionCases());
    await waitFor(() => expect(result.current.loading).toBe(false));
    service.appendEntry.mockRejectedValueOnce('bridge closed');
    await act(async () => {
      expect(
        await result.current.commands.appendEntry({
          caseId: fixture().id,
          type: 'NOTE',
          occurredAt: '2026-08-31T01:05:00.000Z',
          statement: 'Range Officer note',
          officialName: 'Range Officer A',
        }),
      ).toBe(false);
    });
    expect(result.current.error).toBe('Failed to update the interruption record');
  });
});
