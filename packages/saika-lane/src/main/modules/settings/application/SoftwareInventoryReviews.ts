// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';

import { z } from 'zod';

import {
  MAX_SOFTWARE_INVENTORY_BYTES,
  type AppSettingsDto,
  type ReviewedSoftwareInventory,
} from '@/shared/ipc/contracts/settings.contract';
import type { ILocalStorage } from '@/shared/storage/ILocalStorage';
import { findTargetDeviceDefinition } from '@/shared/target/targetDevices';

type Profile = AppSettingsDto['connection'];
const exportedInventory = z.array(
  z.strictObject({
    DownloadVersion: z.string().min(1),
    InventoryFileName: z.string().min(1),
  }),
);
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

function profileKey({ manufacturer, deviceId, serialNumber, vendorId, productId, portName }: Profile): string {
  return (
    'softwareInventory.' + sha256(JSON.stringify([manufacturer, deviceId, serialNumber, vendorId, productId, portName]))
  );
}

function inspect(original: string): ReviewedSoftwareInventory {
  if (Buffer.byteLength(original, 'utf8') > MAX_SOFTWARE_INVENTORY_BYTES)
    throw new Error('The software inventory exceeds 1 MiB.');
  let document: unknown;
  try {
    document = JSON.parse(original.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('The selected file is not a JSON inventory.');
  }
  const result = exportedInventory.safeParse(document);
  if (!result.success)
    throw new Error('Unrecognized SIUS software inventory. Each component needs a file name and download version.');
  return {
    sha256: sha256(original),
    components: result.data.map((row) => ({ name: row.InventoryFileName, version: row.DownloadVersion })),
  };
}

/** Reviewed inventory originals by their SHA-256; filing the same original again keeps the first copy. */
export interface ISoftwareInventoryOriginals {
  file(sha256: string, original: string): void;
  find(sha256: string): string | null;
}

/**
 * File evidence for an unsupported saved profile. The supplier's inventory identifies software components. The
 * originals are kept in the Lane database; the settings store keeps only each profile's latest digest, because it
 * rewrites its whole file on every change.
 */
export class SoftwareInventoryReviews {
  constructor(
    private readonly storage: ILocalStorage,
    private readonly originals: ISoftwareInventoryOriginals,
    private readonly currentProfile: () => Profile,
  ) {}

  review(profile: Profile, original: string): ReviewedSoftwareInventory {
    const key = this.key(profile);
    const receipt = inspect(original);
    // The original is filed before the receipt points to it.
    this.originals.file(receipt.sha256, original);
    this.storage.set(key + '.latest', receipt.sha256);
    return receipt;
  }

  current(profile: Profile): ReviewedSoftwareInventory | null {
    const key = this.key(profile);
    const digest = this.storage.get<string>(key + '.latest');
    if (digest === undefined) return null;
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest))
      throw new Error('Invalid software inventory receipt.');
    const original = this.originals.find(digest);
    if (original === null) throw new Error('The filed software inventory is missing.');
    const receipt = inspect(original);
    if (receipt.sha256 !== digest) throw new Error('The filed software inventory differs from its receipt.');
    return receipt;
  }

  private key(profile: Profile): string {
    const key = profileKey(profile);
    if (key !== profileKey(this.currentProfile()))
      throw new Error('The saved connection profile changed. Reopen its inventory review.');
    const device = findTargetDeviceDefinition(profile.deviceId);
    if (profile.manufacturer !== 'SIUS' || !profile.deviceId || (device?.manufacturer === 'SIUS' && device.adapter))
      throw new Error('Inventory review requires an unsupported saved SIUS profile.');
    return key;
  }
}
