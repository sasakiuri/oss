// SPDX-License-Identifier: Apache-2.0
import { act, waitFor } from '@testing-library/react';
import { expect } from 'vitest';

import { useConfirmDialogStore } from '@/renderer/presentation/stores/ui/confirmDialog.store';

/** Answer the open dialog and flush updates from the action awaiting its result. */
export async function answerConfirm(confirmed: boolean): Promise<string> {
  await waitFor(() => expect(useConfirmDialogStore.getState().isOpen).toBe(true));
  const { message, handleConfirm, handleCancel } = useConfirmDialogStore.getState();
  await act(async () => {
    if (confirmed) handleConfirm();
    else handleCancel();
  });
  return message;
}
