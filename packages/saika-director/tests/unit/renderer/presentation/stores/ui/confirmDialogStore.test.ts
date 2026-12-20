import { beforeEach, describe, expect, it } from 'vitest';

import { useConfirmDialogStore } from '@/renderer/presentation/stores/ui/confirmDialog.store';

describe('useConfirmDialogStore', () => {
  beforeEach(() => {
    useConfirmDialogStore.getState().handleCancel();
  });

  it('resolves true on confirm and false on cancel', async () => {
    const confirmed = useConfirmDialogStore.getState().openConfirm('Confirm first?');
    expect(useConfirmDialogStore.getState()).toMatchObject({ isOpen: true, message: 'Confirm first?' });
    useConfirmDialogStore.getState().handleConfirm();
    await expect(confirmed).resolves.toBe(true);
    expect(useConfirmDialogStore.getState()).toMatchObject({ isOpen: false, message: '', resolve: null });

    const cancelled = useConfirmDialogStore.getState().openConfirm('Confirm second?');
    useConfirmDialogStore.getState().handleCancel();
    await expect(cancelled).resolves.toBe(false);
  });

  it('cancels a pending confirmation before opening a replacement dialog', async () => {
    const first = useConfirmDialogStore.getState().openConfirm('First prompt');
    const second = useConfirmDialogStore.getState().openConfirm('Second prompt');

    const firstOutcome = await Promise.race([
      first.then((value) => ({ settled: true, value })),
      new Promise<{ settled: boolean }>((resolve) => setTimeout(() => resolve({ settled: false }), 50)),
    ]);
    expect(firstOutcome).toEqual({ settled: true, value: false });
    expect(useConfirmDialogStore.getState()).toMatchObject({ isOpen: true, message: 'Second prompt' });

    useConfirmDialogStore.getState().handleConfirm();
    await expect(second).resolves.toBe(true);
  });
});
