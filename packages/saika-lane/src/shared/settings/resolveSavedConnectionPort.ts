// SPDX-License-Identifier: Apache-2.0
import type { ConnectionSettingsDto, PortInfo } from '@/shared/ipc/contracts';

export interface SavedConnectionPortResolution {
  portName: string;
  matchedBy: 'serialNumber';
}

function normalizeIdentifier(value?: string): string | undefined {
  const normalized = value?.trim().toLowerCase();
  return normalized ? normalized : undefined;
}

export function resolveSavedConnectionPort(
  settings: Pick<ConnectionSettingsDto, 'portName' | 'serialNumber' | 'vendorId' | 'productId'>,
  ports: PortInfo[],
): SavedConnectionPortResolution | null {
  const serial = normalizeIdentifier(settings.serialNumber);
  if (!settings.portName || !serial) return null;

  // A path and a model can be reused by another unit after reconnection.
  const matches = ports.filter((port) => normalizeIdentifier(port.serialNumber) === serial);
  if (matches.length !== 1) return null;
  const port = matches[0]!;
  for (const key of ['vendorId', 'productId'] as const) {
    const saved = normalizeIdentifier(settings[key]);
    if (saved && saved !== normalizeIdentifier(port[key])) return null;
  }
  return { portName: port.path, matchedBy: 'serialNumber' };
}
