// SPDX-License-Identifier: Apache-2.0
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SoftwareInventoryReview } from '@/renderer/presentation/components/settings/SoftwareInventoryReview';
import { settingsService } from '@/renderer/services/settingsService';
import {
  MAX_SOFTWARE_INVENTORY_BYTES,
  type AppSettingsDto,
  type ReviewedSoftwareInventory,
} from '@/shared/ipc/contracts/settings.contract';

vi.mock('@/renderer/services/settingsService', () => ({
  settingsService: { getReviewedSoftwareInventory: vi.fn(), reviewSoftwareInventory: vi.fn() },
}));

const getReviewed = vi.mocked(settingsService.getReviewedSoftwareInventory);
const review = vi.mocked(settingsService.reviewSoftwareInventory);

const profile: AppSettingsDto['connection'] = {
  portName: '',
  manufacturer: 'SIUS',
  deviceId: 'HS10',
  serialNumber: '',
  vendorId: '',
  productId: '',
};
const filed: ReviewedSoftwareInventory = {
  sha256: 'a'.repeat(64),
  components: [
    { name: 'SiusData', version: '1.2.3' },
    { name: 'Firmware', version: '4.5' },
  ],
};
const reviewed: ReviewedSoftwareInventory = { sha256: 'b'.repeat(64), components: [] };
const NOTICE =
  'The inventory reports software versions. Device identity and STYX protocol compatibility are unverified. ' +
  'Result import and device control are unavailable for this profile.';

function inventoryFile(bytes: Uint8Array<ArrayBuffer>): File {
  const file = new File([bytes], 'inventory.json', { type: 'application/json' });
  // jsdom's File has no arrayBuffer().
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  return file;
}

/** Renders the review and waits until the filed inventory has loaded and the file input is enabled. */
async function renderLoaded(): Promise<HTMLInputElement> {
  render(<SoftwareInventoryReview profile={profile} />);
  const input = screen.getByLabelText<HTMLInputElement>('Review SIUS software inventory');
  await waitFor(() => expect(input).toBeEnabled());
  return input;
}

describe('SoftwareInventoryReview', () => {
  beforeEach(() => {
    getReviewed.mockReset().mockResolvedValue(null);
    review.mockReset();
  });

  describe('initial load', () => {
    it('shows the filed inventory of the profile once it has loaded', async () => {
      getReviewed.mockResolvedValue(filed);
      render(<SoftwareInventoryReview profile={profile} />);

      expect(screen.getByLabelText('Review SIUS software inventory')).toBeDisabled();
      expect(await screen.findByText(`Inventory SHA-256 ${filed.sha256}`)).toBeVisible();
      expect(getReviewed).toHaveBeenCalledExactlyOnceWith({ profile });
      expect(screen.getByText(NOTICE)).toBeVisible();
      expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
        'SiusData 1.2.3',
        'Firmware 4.5',
      ]);
      expect(screen.getByLabelText('Review SIUS software inventory')).toBeEnabled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows no receipt when nothing is filed for the profile', async () => {
      await renderLoaded();

      expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
      expect(screen.queryByText(/^Inventory SHA-256/)).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it.each([
      { reason: new Error('The filed inventory is unreadable.'), message: 'The filed inventory is unreadable.' },
      { reason: 'unreadable', message: 'Could not read the filed inventory.' },
    ])('shows "$message" when the filed inventory cannot be read', async ({ reason, message }) => {
      getReviewed.mockRejectedValue(reason);
      await renderLoaded();

      expect(screen.getByRole('alert').textContent).toBe(message);
      expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    });
  });

  describe('upload', () => {
    it('reviews the decoded text of an accepted file and shows its receipt', async () => {
      const original = '{"components":[],"site":"Zürich"}';
      review.mockResolvedValue(reviewed);
      const input = await renderLoaded();

      await userEvent.upload(input, inventoryFile(new TextEncoder().encode(original)));

      expect(await screen.findByText(`Inventory SHA-256 ${reviewed.sha256}`)).toBeVisible();
      expect(review).toHaveBeenCalledExactlyOnceWith({ profile, original });
      expect(screen.getByText(NOTICE)).toBeVisible();
      expect(screen.getByText('No components were reported.')).toBeVisible();
      expect(input).toBeEnabled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('rejects a file over the size limit without reviewing it', async () => {
      const input = await renderLoaded();

      await userEvent.upload(input, inventoryFile(new Uint8Array(MAX_SOFTWARE_INVENTORY_BYTES + 1)));

      expect(await screen.findByRole('alert')).toHaveTextContent(/^The software inventory exceeds 1 MiB\.$/);
      expect(review).not.toHaveBeenCalled();
      expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    });

    it('rejects a file that is not UTF-8 without reviewing it', async () => {
      const input = await renderLoaded();

      await userEvent.upload(input, inventoryFile(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])));

      // The decoder's own message, as Node and Chromium word it.
      expect(await screen.findByRole('alert')).toHaveTextContent('The encoded data was not valid');
      expect(review).not.toHaveBeenCalled();
      expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    });

    it('replaces a failed read with the upload: no message while reviewing, then the receipt', async () => {
      getReviewed.mockRejectedValue(new Error('The filed inventory is unreadable.'));
      let answer!: (receipt: ReviewedSoftwareInventory) => void;
      review.mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const input = await renderLoaded();
      expect(screen.getByRole('alert')).toHaveTextContent('The filed inventory is unreadable.');

      await userEvent.upload(input, inventoryFile(new TextEncoder().encode('{}')));
      await waitFor(() => expect(review).toHaveBeenCalledExactlyOnceWith({ profile, original: '{}' }));
      expect(input).toBeDisabled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      answer(reviewed);
      expect(await screen.findByText(`Inventory SHA-256 ${reviewed.sha256}`)).toBeVisible();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(input).toBeEnabled();
    });

    it('shows the message of a failed review and keeps the filed receipt', async () => {
      getReviewed.mockResolvedValue(filed);
      review.mockRejectedValue(new Error('The file is not a SIUS software inventory.'));
      const input = await renderLoaded();

      await userEvent.upload(input, inventoryFile(new TextEncoder().encode('{}')));

      expect(await screen.findByRole('alert')).toHaveTextContent(/^The file is not a SIUS software inventory\.$/);
      expect(review).toHaveBeenCalledExactlyOnceWith({ profile, original: '{}' });
      expect(screen.getByText(`Inventory SHA-256 ${filed.sha256}`)).toBeVisible();
      expect(input).toBeEnabled();
    });
  });
});
