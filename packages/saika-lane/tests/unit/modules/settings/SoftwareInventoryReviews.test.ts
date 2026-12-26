// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { SoftwareInventoryReviews } from '@/main/modules/settings/application/SoftwareInventoryReviews';
import { SqliteSoftwareInventoryOriginals } from '@/main/modules/settings/infra/SqliteSoftwareInventoryOriginals';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';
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

function filed() {
  const database = createSqliteDb(':memory:');
  return { database, originals: new SqliteSoftwareInventoryOriginals(database) };
}

describe('SoftwareInventoryReviews', () => {
  it('keeps original bytes, repeated entries and a separate receipt for each source', () => {
    const storage = createMockStorage();
    const { originals } = filed();
    let current = profile;
    const reviews = new SoftwareInventoryReviews(storage, originals, () => current);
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
    const later = reviews.review(current, '[]');
    expect(originals.find(digest)).toBe(original);
    // The settings store keeps only the latest digest of each profile, never an original.
    expect(Object.values(storage.getAll())).toEqual([later.sha256]);
    current = { ...profile, serialNumber: 'source-2' };
    expect(reviews.current(current)).toBeNull();
    expect(() => reviews.review(profile, '[]')).toThrow(/changed/);
  });

  it('checks the raw byte limit and detects changes to a filed original', () => {
    const { database, originals } = filed();
    const reviews = new SoftwareInventoryReviews(createMockStorage(), originals, () => profile);
    expect(() => reviews.review(profile, '€'.repeat(350000))).toThrow(/exceeds/);
    const receipt = reviews.review(profile, '[ ]');
    database
      .prepare('UPDATE software_inventory_originals SET original = ? WHERE sha256 = ?')
      .run(Buffer.from('[]'), receipt.sha256);
    expect(() => reviews.current(profile)).toThrow(/differs/);
    database.prepare('DELETE FROM software_inventory_originals').run();
    expect(() => reviews.current(profile)).toThrow(/missing/);
  });

  it('requires the saved manufacturer and a device identifier', () => {
    for (const invalid of [
      { ...profile, manufacturer: 'CUSTOM' as const },
      { ...profile, deviceId: '' },
    ]) {
      const reviews = new SoftwareInventoryReviews(createMockStorage(), filed().originals, () => invalid);
      expect(() => reviews.review(invalid, '[]')).toThrow(/unsupported saved SIUS/);
    }
  });

  it('files each original once and keeps its exact text', () => {
    const { database, originals } = filed();
    const original = '\uFEFF[{"InventoryFileName":"π","DownloadVersion":"1"}]\r\n';
    const digest = createHash('sha256').update(original).digest('hex');
    originals.file(digest, original);
    originals.file(digest, original);
    expect(originals.find(digest)).toBe(original);
    expect(originals.find('0'.repeat(64))).toBeNull();
    expect(database.prepare('SELECT COUNT(*) AS count FROM software_inventory_originals').get()).toEqual({ count: 1 });
  });
});
