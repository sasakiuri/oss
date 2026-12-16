// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';

import { reportService } from '@/renderer/services/reportService';
import { settingsService } from '@/renderer/services/settingsService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { PrinterDto, PrintSettingsDto } from '@/shared/ipc/contracts';
import { PrintSettingsSchema } from '@/shared/ipc/contracts/settings.contract';

/**
 * The printing settings draft and the system printers: both are read on mount, each with its own error; the
 * printers can be refreshed and the draft saved.
 */
export function useSettingsPrintingTab() {
  const [settings, setSettings] = useState<PrintSettingsDto | null>(null);
  const [printers, setPrinters] = useState<PrinterDto[]>([]);
  const [refreshing, setRefreshing] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [printerError, setPrinterError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([settingsService.getAppSettings(), reportService.listPrinters()]).then(
      ([document, list]) => {
        if (cancelled) return;
        if (document.status === 'fulfilled') setSettings(PrintSettingsSchema.parse(document.value.printing ?? {}));
        else setError('Failed to load printing settings. Close Settings and try again.');
        if (list.status === 'fulfilled') setPrinters(list.value);
        else setPrinterError('Failed to load printers. Check the system printer settings and refresh.');
        setRefreshing(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const refresh = async () => {
    setRefreshing(true);
    setPrinterError(null);
    try {
      setPrinters(await reportService.listPrinters());
    } catch {
      setPrinters([]);
      setPrinterError('Failed to load printers. Check the system printer settings and refresh.');
    } finally {
      setRefreshing(false);
    }
  };

  const update = (patch: Partial<PrintSettingsDto>) => {
    setSettings((current) => (current ? { ...current, ...patch } : current));
    setSaved(false);
    setError(null);
  };

  const save = async () => {
    if (!settings || saving) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      await settingsService.savePrintSettings(PrintSettingsSchema.parse(settings));
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err, 'Failed to save printing settings'));
    } finally {
      setSaving(false);
    }
  };

  return { settings, printers, refreshing, saving, error, printerError, saved, refresh, update, save };
}
