// SPDX-License-Identifier: Apache-2.0
import { ConnectToTargetToken } from '@/main/modules/connection';
import type { IUSBConnectionManager } from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { IAppSettingsStore } from '@/main/modules/settings/application/IAppSettingsStore';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import { resolveAutoConnectSettings } from '@/main/resolveAutoConnectSettings';
import { CommandBus } from '@/main/shared-infra/cqrs';
import { getLogger } from '@/main/shared-infra/logging';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { StartupStateDto } from '@/shared/ipc/contracts/startup.contract';
import { findTargetDeviceDefinition } from '@/shared/target/targetDevices';

export function scheduleAutoConnect(
  settingsStore: IAppSettingsStore,
  usbManager: Pick<IUSBConnectionManager, 'listPorts'>,
  commandBus: CommandBus,
  ready: Promise<StartupStateDto>,
): void {
  void (async () => {
    if ((await ready).status !== 'READY') return;
    const logger = getLogger();
    let settings = settingsStore.getConnectionSettings();

    if (!settings) {
      logger.info('Auto-connect: no saved connection settings found, skipping.', 'main');
      return;
    }

    try {
      const ports = await usbManager.listPorts();
      const resolvedSettings = resolveAutoConnectSettings(settings, ports);

      if (!resolvedSettings) {
        logger.warn('Auto-connect: saved device identity could not be confirmed, skipping.', 'main', {
          savedPortName: settings.portName,
        });
        return;
      } else if (resolvedSettings.shouldPersist) {
        const previousPortName = settings.portName;
        settings = resolvedSettings.settings;
        settingsStore.saveConnectionSettings(settings);
        logger.info('Auto-connect: refreshed saved device settings from current ports.', 'main', {
          previousPortName,
          resolvedPortName: resolvedSettings.settings.portName,
          matchedBy: resolvedSettings.resolvedPort.matchedBy,
          identityUpdated: resolvedSettings.identityUpdated,
        });
      } else {
        settings = resolvedSettings.settings;
      }
    } catch (err) {
      logger.warn('Auto-connect: failed to inspect current ports, skipping.', 'main', {
        error: errorMessage(err),
      });
      return;
    }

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

    const baudRate = findTargetDeviceDefinition(settings.deviceId)?.serialConfig.baudRate;

    commandBus
      .execute(ConnectToTargetToken, {
        portName: settings.portName,
        manufacturer,
        deviceId: settings.deviceId,
        baudRate,
      })
      .then(() => {
        logger.info('Auto-connect: connection established successfully.', 'main');
      })
      .catch((err: unknown) => {
        logger.warn('Auto-connect: connection failed, manual connection required.', 'main', {
          error: errorMessage(err),
        });
      });
  })();
}
