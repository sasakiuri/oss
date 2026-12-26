// SPDX-License-Identifier: Apache-2.0
import { useBusyAction } from '@/renderer/presentation/hooks/useBusyAction';
import { useLoadedValue } from '@/renderer/presentation/hooks/useLoadedValue';
import { readBoundedUtf8File } from '@/renderer/presentation/utils/readBoundedUtf8File';
import { settingsService } from '@/renderer/services/settingsService';
import { errorMessage } from '@/shared/errors/errorMessage';
import { MAX_SOFTWARE_INVENTORY_BYTES, type AppSettingsDto } from '@/shared/ipc/contracts/settings.contract';

/**
 * The software inventory filed for a profile, read on mount, and the review of an uploaded inventory, whose
 * receipt replaces it. An upload also replaces a failed read: its message is hidden while the review runs and
 * gone once a review succeeds.
 */
export function useSoftwareInventoryReview(profile: AppSettingsDto['connection']) {
  const receipt = useLoadedValue(() => settingsService.getReviewedSoftwareInventory({ profile }), [profile]);
  const { busy, error, run } = useBusyAction();

  const review = (file: File) =>
    run(async () => {
      const original = await readBoundedUtf8File(
        file,
        MAX_SOFTWARE_INVENTORY_BYTES,
        'The software inventory exceeds 1 MiB.',
      );
      receipt.set(await settingsService.reviewSoftwareInventory({ profile, original }));
    });

  const readError =
    busy || receipt.error === null ? null : errorMessage(receipt.error, 'Could not read the filed inventory.');
  return { receipt: receipt.value, loading: receipt.loading, busy, error: error ?? readError, review };
}
