// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';

import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { settingsService } from '@/renderer/services/settingsService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { AppSettingsInputDto, SettingsFileInfoDto } from '@/shared/ipc/contracts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readSettingsDocument() {
  const settings = await settingsService.getAppSettings();
  let metadata: SettingsFileInfoDto | null = null;

  try {
    metadata = await settingsService.getSettingsFileInfo();
  } catch {
    metadata = null;
  }

  return { settings, metadata };
}

/** The settings.json draft, its file path and error; loads the document on mount and on reload, and saves it. */
export function useSettingsJsonTab() {
  const laneNumber = usePreferencesStore((state) => state.laneNumber);
  const audioVolume = usePreferencesStore((state) => state.audioVolume);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [settingsFilePath, setSettingsFilePath] = useState('');
  const draftRevision = useRef(0);
  /** Numbers the loads; only the newest one, while the tab is shown, applies its answer. */
  const latestLoadRef = useRef(0);

  /** Reloads the document; a draft edited while loading is kept. */
  const load = async () => {
    const request = ++latestLoadRef.current;
    const isCancelled = () => request !== latestLoadRef.current;
    try {
      setError(null);
      setDraft('');
      setSettingsFilePath('');
      const started = ++draftRevision.current;
      const { settings, metadata } = await readSettingsDocument();
      if (isCancelled()) {
        return;
      }

      setSettingsFilePath(metadata?.path ?? 'Unavailable');
      if (started === draftRevision.current) {
        setDraft(JSON.stringify(settings, null, 2));
      }
    } catch (err) {
      if (!isCancelled()) {
        setError(errorMessage(err));
      }
    }
  };

  useEffect(() => {
    void load();
    return () => {
      latestLoadRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setError(null);
  }, [laneNumber, audioVolume]);

  const editDraft = (value: string) => {
    draftRevision.current += 1;
    setDraft(value);
  };

  const reload = () => {
    void load();
  };

  const save = async () => {
    const started = ++draftRevision.current;
    try {
      setError(null);
      const parsed = JSON.parse(draft) as unknown;
      const normalizedSettings =
        isRecord(parsed) &&
        isRecord(parsed.mqtt) &&
        typeof parsed.mqtt.laneId === 'string' &&
        parsed.mqtt.laneId.trim() === ''
          ? {
              ...parsed,
              mqtt: {
                enabled: parsed.mqtt.enabled,
                brokerUrl: parsed.mqtt.brokerUrl,
                laneAlias: parsed.mqtt.laneAlias,
                autoConnect: parsed.mqtt.autoConnect,
              },
            }
          : parsed;

      await settingsService.saveAppSettings({ settings: normalizedSettings as AppSettingsInputDto });
      const normalized = await settingsService.getAppSettings();
      // Apply saved preferences even when the editor has moved on to a newer draft.
      if (started === draftRevision.current) setDraft(JSON.stringify(normalized, null, 2));
      // The running session keeps its own discipline.
      usePreferencesStore.getState().applyUserPreferences(normalized.userPreferences);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return { draft, error, settingsFilePath, editDraft, reload, save };
}
