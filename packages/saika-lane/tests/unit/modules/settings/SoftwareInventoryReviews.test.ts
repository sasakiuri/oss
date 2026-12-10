// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { SoftwareInventoryReviews } from '@/main/modules/settings/application/SoftwareInventoryReviews';
import type { AppSettingsDto } from '@/shared/ipc/contracts';

import { createMockStorage } from '../../../helpers/mockDependencies';

const profile: AppSettingsDto['connection'] = {
  manufacturer: 'SIUS',
  deviceId: 'unknown source',
  serialNumber: 'source-1',
  portName: '',
  vendorId: '',
  productId: '',
};

describe('SoftwareInventoryReviews', () => {
  it('keeps original bytes, repeated entries and a separate receipt for each source', () => {
    const storage = createMockStorage();
    let current = profile;
    const reviews = new SoftwareInventoryReviews(storage, () => current);
    const row = { InventoryFileName: 'component', DownloadVersion: '1' };
    const original = '\uFEFF' + JSON.stringify([row, row]) + '\r\n';
    const digest = createHash('sha256').update(original).digest('hex');
    const receipt = reviews.review(current, original);
    expect(receipt).toEqual({
      sha256: digest,
      components: [
        { name: 'component', version: '1' },
        { name: 'component', version: '1' },
      ],
    });
    expect(reviews.current(current)).toEqual(receipt);
    expect(() => reviews.review(current, '[{"Version":"1"}]')).toThrow(/Unrecognized/);
    expect(reviews.current(current)).toEqual(receipt);
    reviews.review(current, '[]');
    expect(Object.values(storage.getAll())).toContain(original);
    current = { ...profile, serialNumber: 'source-2' };
    expect(reviews.current(current)).toBeNull();
    expect(() => reviews.review(profile, '[]')).toThrow(/changed/);
  });

  it('checks the raw byte limit and detects changes to a filed original', () => {
    const storage = createMockStorage();
    const reviews = new SoftwareInventoryReviews(storage, () => profile);
    expect(() => reviews.review(profile, '€'.repeat(350000))).toThrow(/exceeds/);
    const receipt = reviews.review(profile, '[ ]');
    const inputKey = Object.keys(storage.getAll()).find((k) => k.endsWith('.originals.' + receipt.sha256));
    expect(inputKey).toBeDefined();
    storage.set(inputKey!, '[]');
    expect(() => reviews.current(profile)).toThrow(/differs/);
  });

  it('requires the saved manufacturer and a device identifier', () => {
    for (const invalid of [
      { ...profile, manufacturer: 'CUSTOM' as const },
      { ...profile, deviceId: '' },
    ]) {
      const reviews = new SoftwareInventoryReviews(createMockStorage(), () => invalid);
      expect(() => reviews.review(invalid, '[]')).toThrow(/unsupported saved SIUS/);
    }
  });
});
