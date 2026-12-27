// SPDX-License-Identifier: Apache-2.0
import { ConnectSavedTargetToken, type ConnectToTargetResult } from '@/main/modules/connection';
import type { IUSBConnectionManager } from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { IAppSettingsStore } from '@/main/modules/settings/application/IAppSettingsStore';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import { type AutoConnectSettingsResolution, resolveAutoConnectSettings } from '@/main/resolveAutoConnectSettings';
import type { CommandBus } from '@/main/shared-infra/cqrs';
import { getLogger } from '@/main/shared-infra/logging';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { StartupStateDto } from '@/shared/ipc/contracts/startup.contract';
import { findTargetDeviceDefinition } from '@/shared/target/targetDevices';

export async function scheduleAutoConnect(
  settingsStore: IAppSettingsStore,
  usbManager: Pick<IUSBConnectionManager, 'listPorts' | 'isCurrentConnection'>,
  commandBus: CommandBus,
  ready: Promise<StartupStateDto>,
): Promise<void> {
  if ((await ready).status !== 'READY') return;
  const logger = getLogger();
  const saved = settingsStore.getConnectionSettings();
  if (!saved) {
    logger.info('Auto-connect: no saved connection settings found, skipping.', 'main');
    return;
  }

  let resolved: AutoConnectSettingsResolution | null;
  try {
    resolved = resolveAutoConnectSettings(saved, await usbManager.listPorts());
  } catch (err) {
    logger.warn('Auto-connect: failed to inspect current ports, skipping.', 'main', {
      error: errorMessage(err),
    });
    return;
  }
  if (!resolved) {
    logger.warn('Auto-connect: saved device identity could not be confirmed, skipping.', 'main', {
      savedPortName: saved.portName,
    });
    return;
  }

  const { settings } = resolved;
  let manufacturer: TargetManufacturer;
  try {
    manufacturer = TargetManufacturer.fromValue(settings.manufacturer);
  } catch (err) {
    logger.warn('Auto-connect: invalid manufacturer in saved settings, skipping.', 'main', {
      error: errorMessage(err),
    });
    return;
  }

  logger.info(`Auto-connect: attempting connection to ${settings.portName} (${settings.manufacturer})`, 'main');
  let result: ConnectToTargetResult | null;
  try {
    result = await commandBus.execute(ConnectSavedTargetToken, {
      portName: settings.portName,
      manufacturer,
      deviceId: settings.deviceId,
      baudRate: findTargetDeviceDefinition(settings.deviceId)?.serialConfig.baudRate,
    });
  } catch (err) {
    logger.warn('Auto-connect: connection failed, manual connection required.', 'main', {
      error: errorMessage(err),
    });
    return;
  }
  if (!result) {
    logger.info('Auto-connect: keeping the manually selected device.', 'main');
    return;
  }
  logger.info('Auto-connect: connection established successfully.', 'main');

  // Discovery alone must not change the operator's saved port or device.
  if (!resolved.shouldPersist || !usbManager.isCurrentConnection(result.connectionId, { requireConnected: true }))
    return;
  try {
    settingsStore.saveConnectionSettings(settings);
    logger.info('Auto-connect: refreshed saved device settings from current ports.', 'main', {
      previousPortName: saved.portName,
      resolvedPortName: settings.portName,
      matchedBy: resolved.resolvedPort.matchedBy,
      identityUpdated: resolved.identityUpdated,
    });
  } catch (err) {
    logger.warn('Auto-connect: failed to save the connected device settings.', 'main', { error: errorMessage(err) });
  }
}
