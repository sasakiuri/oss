// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';

import { InlineError } from '@/renderer/presentation/components/common/InlineError';
import { useBusyAction } from '@/renderer/presentation/hooks/useBusyAction';
import { readBoundedUtf8File } from '@/renderer/presentation/utils/readBoundedUtf8File';
import { settingsService } from '@/renderer/services/settingsService';
import {
  MAX_SOFTWARE_INVENTORY_BYTES,
  type AppSettingsDto,
  type ReviewedSoftwareInventory,
} from '@/shared/ipc/contracts/settings.contract';

export function SoftwareInventoryReview({ profile }: { profile: AppSettingsDto['connection'] }) {
  const [receipt, setReceipt] = useState<ReviewedSoftwareInventory | null>(null);
  const [loading, setLoading] = useState(true);
  const { busy, error, setError, run } = useBusyAction();

  useEffect(() => {
    let mounted = true;
    settingsService
      .getReviewedSoftwareInventory({ profile })
      .then((result) => {
        if (mounted) setReceipt(result);
      })
      .catch((reason: unknown) => {
        if (mounted) setError(reason instanceof Error ? reason.message : 'Could not read the filed inventory.');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [profile, setError]);

  return (
    <section aria-label="Software inventory">
      <label className="block">
        Review SIUS software inventory
        <input
          type="file"
          accept=".json,application/json"
          className="block"
          disabled={loading || busy}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (!file) return;
            void run(async () => {
              const original = await readBoundedUtf8File(
                file,
                MAX_SOFTWARE_INVENTORY_BYTES,
                'The software inventory exceeds 1 MiB.',
              );
              setReceipt(await settingsService.reviewSoftwareInventory({ profile, original }));
            });
          }}
        />
      </label>
      {receipt && (
        <div aria-live="polite">
          <p>
            The inventory reports software versions. Device identity and STYX protocol compatibility are unverified.
            Result import and device control are unavailable for this profile.
          </p>
          {receipt.components.length > 0 ? (
            <ul>
              {receipt.components.map(({ name, version }, index) => (
                <li key={index}>
                  {name} {version}
                </li>
              ))}
            </ul>
          ) : (
            <p>No components were reported.</p>
          )}
          <p className="break-all">Inventory SHA-256 {receipt.sha256}</p>
        </div>
      )}
      {error && <InlineError>{error}</InlineError>}
    </section>
  );
}
