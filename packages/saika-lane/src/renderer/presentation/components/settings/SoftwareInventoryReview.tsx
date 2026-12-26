// SPDX-License-Identifier: Apache-2.0
import { InlineError } from '@/renderer/presentation/components/common/InlineError';
import type { AppSettingsDto } from '@/shared/ipc/contracts/settings.contract';

import { useSoftwareInventoryReview } from './useSoftwareInventoryReview';

export function SoftwareInventoryReview({ profile }: { profile: AppSettingsDto['connection'] }) {
  const { receipt, loading, busy, error, review } = useSoftwareInventoryReview(profile);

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
            void review(file);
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
