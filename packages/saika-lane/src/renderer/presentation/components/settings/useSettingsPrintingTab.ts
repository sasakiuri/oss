// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { useLoadedValue } from '@/renderer/presentation/hooks/useLoadedValue';
import { reportService } from '@/renderer/services/reportService';
import { settingsService } from '@/renderer/services/settingsService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { PrinterDto, PrintSettingsDto } from '@/shared/ipc/contracts';
import { PrintSettingsSchema } from '@/shared/ipc/contracts/settings.contract';

const NO_PRINTERS: PrinterDto[] = [];

/**
 * The printing settings draft and the system printers: both are read on mount, each with its own error; the
 * printers can be refreshed, keeping only the newest list, and the draft saved.
 */
export function useSettingsPrintingTab() {
  const draft = useLoadedValue(
    async () => PrintSettingsSchema.parse((await settingsService.getAppSettings()).printing ?? {}),
    [],
  );
  const printerList = useLoadedValue(() => reportService.listPrinters(), []);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const settings = draft.value;

  const update = (patch: Partial<PrintSettingsDto>) => {
    if (settings) draft.set({ ...settings, ...patch });
    setSaved(false);
    setSaveError(null);
  };

  const save = async () => {
    if (!settings || saving) return;
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      await settingsService.savePrintSettings({ settings: PrintSettingsSchema.parse(settings) });
      setSaved(true);
    } catch (err) {
      setSaveError(errorMessage(err, 'Failed to save printing settings'));
    } finally {
      setSaving(false);
    }
  };

  return {
    settings,
    printers: printerList.error ? NO_PRINTERS : (printerList.value ?? NO_PRINTERS),
    refreshing: draft.loading || printerList.loading,
    saving,
    error: draft.error ? 'Failed to load printing settings. Close Settings and try again.' : saveError,
    printerError: printerList.error ? 'Failed to load printers. Check the system printer settings and refresh.' : null,
    saved,
    refresh: printerList.reload,
    update,
    save,
  };
}
