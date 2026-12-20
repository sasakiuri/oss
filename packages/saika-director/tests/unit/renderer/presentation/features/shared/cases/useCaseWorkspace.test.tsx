import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCaseWorkspace } from '@/renderer/presentation/features/shared/cases/useCaseWorkspace';
import { ServiceError } from '@/renderer/services/serviceError';

interface TestCase {
  readonly id: string;
  readonly summary: string;
  readonly open: boolean;
}

const testCase = (overrides: Partial<TestCase> = {}): TestCase => ({
  id: 'case-1',
  summary: 'Case',
  open: true,
  ...overrides,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** The scope a query reads: an event, or every case. */
type Scope = { readonly scopeType: 'EVENT'; readonly scopeId: string } | undefined;

const list = vi.fn<(scope: Scope) => Promise<TestCase[]>>();
const scope = (scopeId: string): Scope => ({ scopeType: 'EVENT', scopeId });

/** Renders the workspace of one scope, or of every case when `id` is undefined. */
function renderWorkspace(id?: string, wrapper?: typeof StrictMode) {
  return renderHook(
    ({ id: scopeId }: { id?: string }) =>
      useCaseWorkspace(scopeId ?? 'ALL', {
        load: () => list(scopeId ? scope(scopeId) : undefined),
        casesOf: (cases) => cases,
        isDefaultCandidate: (record) => record.open,
        loadFailure: 'Failed to load cases',
        mutationFailure: 'Failed to update the case',
      }),
    {
      initialProps: { id },
      wrapper,
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  list.mockResolvedValue([]);
});

describe('useCaseWorkspace', () => {
  describe('queries', () => {
    it('lists the cases of the scope, or every case without a scope', async () => {
      const { result, rerender } = renderWorkspace('A');
      await waitFor(() => expect(result.current.loading).toBe(false));
      rerender({ id: undefined });
      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(list.mock.calls).toEqual([[scope('A')], [undefined]]);
    });

    it('keeps the newest refresh when an older request finishes last', async () => {
      const first = deferred<TestCase[]>();
      list.mockReturnValueOnce(first.promise).mockResolvedValueOnce([testCase({ summary: 'Current' })]);
      const { result } = renderWorkspace();
      await act(() => result.current.loadCases());
      await act(async () => first.resolve([testCase({ summary: 'Obsolete' })]));
      expect(result.current.selectedCase?.summary).toBe('Current');
      expect(result.current.loading).toBe(false);
    });

    it('invalidates the previous visit even when returning to the same scope', async () => {
      const first = deferred<TestCase[]>();
      list.mockReturnValueOnce(first.promise);
      const { result, rerender } = renderWorkspace('A');
      rerender({ id: 'B' });
      await waitFor(() => expect(result.current.loading).toBe(false));
      list.mockResolvedValueOnce([testCase({ summary: 'New visit' })]);
      rerender({ id: 'A' });
      await waitFor(() => expect(result.current.selectedCase?.summary).toBe('New visit'));
      await act(async () => first.resolve([testCase({ summary: 'Old visit' })]));
      expect(result.current.selectedCase?.summary).toBe('New visit');
    });

    it('clears the old cases while the next scope is loading', async () => {
      list.mockResolvedValueOnce([testCase()]);
      const { result, rerender } = renderWorkspace('A');
      await waitFor(() => expect(result.current.cases).toHaveLength(1));
      const pending = deferred<TestCase[]>();
      list.mockReturnValueOnce(pending.promise);
      rerender({ id: 'B' });
      expect(result.current.cases).toEqual([]);
      expect(result.current.selectedCase).toBeNull();
      expect(result.current.loading).toBe(true);
      await act(async () => pending.resolve([]));
    });

    it('shows the message of a failed query and keeps the cases', async () => {
      list.mockResolvedValueOnce([testCase()]);
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.cases).toHaveLength(1));
      list.mockRejectedValueOnce(new ServiceError('Ledger unavailable'));
      await act(() => result.current.loadCases());
      expect(result.current.error).toBe('Ledger unavailable');
      expect(result.current.cases).toHaveLength(1);
      expect(result.current.loading).toBe(false);
    });

    it('shows the load fallback text when the query rejects with a non-error value', async () => {
      list.mockRejectedValueOnce('bridge closed');
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(result.current.error).toBe('Failed to load cases');
    });

    it('ignores requests from a discarded Strict Mode effect', async () => {
      const discarded = deferred<TestCase[]>();
      list.mockReturnValueOnce(discarded.promise).mockResolvedValueOnce([testCase()]);
      const { result } = renderWorkspace(undefined, StrictMode);
      await waitFor(() => expect(result.current.cases).toHaveLength(1));
      await act(async () => discarded.reject(new Error('Discarded request')));
      expect(result.current.error).toBeNull();
      expect(result.current.cases).toHaveLength(1);
    });
  });

  describe('selection', () => {
    it('selects the newest default candidate', async () => {
      list.mockResolvedValue([
        testCase({ id: 'older-open', open: true }),
        testCase({ id: 'newer-open', open: true }),
        testCase({ id: 'closed', open: false }),
      ]);
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.selectedCaseId).toBe('newer-open'));
    });

    it('selects the newest case when no case is a default candidate', async () => {
      list.mockResolvedValue([testCase({ id: 'older', open: false }), testCase({ id: 'newer', open: false })]);
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.selectedCaseId).toBe('newer'));
    });

    it('keeps the selected case while a reload still lists it', async () => {
      list.mockResolvedValue([testCase({ id: 'first' }), testCase({ id: 'second' })]);
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.selectedCaseId).toBe('second'));
      act(() => result.current.selectCase('first'));
      await act(() => result.current.loadCases());
      expect(result.current.selectedCaseId).toBe('first');
    });

    it('ignores selectCase from an ended visit', async () => {
      list.mockResolvedValue([testCase({ id: 'a-case' })]);
      const { result, rerender } = renderWorkspace('event-a');
      await waitFor(() => expect(result.current.selectedCaseId).toBe('a-case'));
      const staleSelectCase = result.current.selectCase;

      list.mockResolvedValue([testCase({ id: 'b-case' })]);
      rerender({ id: 'event-b' });
      await waitFor(() => expect(result.current.selectedCaseId).toBe('b-case'));

      act(() => staleSelectCase('a-case'));
      expect(result.current.selectedCaseId).toBe('b-case');
    });
  });

  describe('commands', () => {
    it('selects the changed case and reloads after a command succeeded', async () => {
      list.mockResolvedValue([testCase({ id: 'first', summary: 'First' }), testCase({ id: 'second' })]);
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.selectedCaseId).toBe('second'));
      list.mockResolvedValue([testCase({ id: 'first', summary: 'Changed' }), testCase({ id: 'second' })]);
      await act(async () => {
        expect(await result.current.runMutation(async () => testCase({ id: 'first' }))).toBe(true);
      });
      expect(result.current.selectedCase?.summary).toBe('Changed');
      expect(list).toHaveBeenCalledTimes(2);
      expect(result.current.saving).toBe(false);
    });

    it('keeps a selection made while a command was pending', async () => {
      list.mockResolvedValue([testCase({ id: 'first' }), testCase({ id: 'second' })]);
      const command = deferred<TestCase>();
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.selectedCaseId).toBe('second'));
      let pending!: Promise<boolean>;
      act(() => {
        pending = result.current.runMutation(() => command.promise);
      });
      act(() => result.current.selectCase('first'));
      await act(async () => {
        command.resolve(testCase({ id: 'second' }));
        await pending;
      });
      expect(result.current.selectedCaseId).toBe('first');
    });

    it('reads the current method only for an accepted command', async () => {
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.loading).toBe(false));
      const reply = deferred<{ success: true; data: TestCase }>();
      const send = vi.fn((_input: string) => reply.promise);
      const getMethod = vi.fn(() => send);
      const create = result.current.caseCommand(getMethod);
      expect(getMethod).not.toHaveBeenCalled();
      await act(async () => {
        const first = create('First');
        expect(await create('Second')).toBe(false);
        reply.resolve({ success: true, data: testCase() });
        expect(await first).toBe(true);
      });
      expect(getMethod).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledExactlyOnceWith('First');
    });

    it('reloads after a failed command before exposing its error, and permits a retry', async () => {
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.loading).toBe(false));
      list.mockResolvedValueOnce([testCase({ summary: 'Persisted before acknowledgement failed' })]);
      await act(async () => {
        expect(await result.current.runMutation(() => Promise.reject(new Error('Acknowledgement lost')))).toBe(false);
      });
      expect(result.current.selectedCase?.summary).toBe('Persisted before acknowledgement failed');
      expect(result.current.error).toBe('Acknowledgement lost');
      expect(result.current.saving).toBe(false);
      await act(async () => {
        expect(await result.current.runMutation(async () => testCase())).toBe(true);
      });
      expect(result.current.error).toBeNull();
    });

    it('keeps the command error when the recovery query also fails', async () => {
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.loading).toBe(false));
      list.mockRejectedValueOnce(new Error('Query failed'));
      await act(async () => {
        expect(await result.current.runMutation(() => Promise.reject(new Error('Case is closed')))).toBe(false);
      });
      expect(result.current.error).toBe('Case is closed');
      expect(result.current.loading).toBe(false);
      expect(result.current.saving).toBe(false);
    });

    it('shows the command fallback text when a command rejects with a non-error value', async () => {
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.loading).toBe(false));
      await act(async () => {
        expect(await result.current.runMutation(() => Promise.reject('bridge closed'))).toBe(false);
      });
      expect(result.current.error).toBe('Failed to update the case');
    });

    it('runs one command at a time', async () => {
      const command = deferred<TestCase>();
      const second = vi.fn(async () => testCase());
      const { result } = renderWorkspace();
      await waitFor(() => expect(result.current.loading).toBe(false));
      let pending!: Promise<boolean>;
      act(() => {
        pending = result.current.runMutation(() => command.promise);
      });
      expect(await result.current.runMutation(second)).toBe(false);
      expect(second).not.toHaveBeenCalled();
      await act(async () => {
        command.resolve(testCase());
        await pending;
      });
    });

    it.each(['resolve', 'reject'] as const)(
      'ignores a command of an earlier visit that completes with %s',
      async (completion) => {
        const oldCommand = deferred<TestCase>();
        const currentCommand = deferred<TestCase>();
        const { result, rerender } = renderWorkspace('A');
        await waitFor(() => expect(result.current.loading).toBe(false));
        let oldResult!: Promise<boolean>;
        act(() => {
          oldResult = result.current.runMutation(() => oldCommand.promise);
        });
        rerender({ id: 'B' });
        await waitFor(() => expect(result.current.loading).toBe(false));
        rerender({ id: 'A' });
        await waitFor(() => expect(result.current.loading).toBe(false));
        let currentResult!: Promise<boolean>;
        act(() => {
          currentResult = result.current.runMutation(() => currentCommand.promise);
        });
        await act(async () => {
          if (completion === 'resolve') oldCommand.resolve(testCase());
          else oldCommand.reject(new Error('Old failure'));
          expect(await oldResult).toBe(false);
        });
        expect(list).toHaveBeenCalledTimes(3);
        expect(result.current.selectedCase).toBeNull();
        expect(result.current.error).toBeNull();
        expect(result.current.saving).toBe(true);
        await act(async () => {
          currentCommand.resolve(testCase());
          expect(await currentResult).toBe(true);
        });
        expect(result.current.saving).toBe(false);
      },
    );

    it('does not reload after a command completes on an unmounted panel', async () => {
      const command = deferred<TestCase>();
      const { result, unmount } = renderWorkspace();
      await waitFor(() => expect(result.current.loading).toBe(false));
      let pending!: Promise<boolean>;
      act(() => {
        pending = result.current.runMutation(() => command.promise);
      });
      unmount();
      command.resolve(testCase());
      expect(await pending).toBe(false);
      expect(list).toHaveBeenCalledTimes(1);
    });
  });
});
