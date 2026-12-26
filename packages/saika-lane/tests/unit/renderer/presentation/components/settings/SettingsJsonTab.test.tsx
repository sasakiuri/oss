// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { SettingsJsonTab } from '@/renderer/presentation/components/settings/SettingsJsonTab';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { PrintSettingsSchema, settingsContract, type AppSettingsDto } from '@/shared/ipc/contracts';

import {
  buildAppSettings,
  installMockElectronAPI,
  type MockedElectronAPI,
} from '../../../../../helpers/mockElectronAPI';

describe('SettingsJsonTab', () => {
  let api: MockedElectronAPI;

  beforeEach(() => {
    api = installMockElectronAPI();
    api.settings.saveAppSettings.mockResolvedValue({ success: true });
    useSessionStore.getState().resetSession();
    usePreferencesStore.getState().applyUserPreferences({ laneNumber: 1 });
  });

  it('shows the settings path placeholder while loading and Unavailable without metadata', async () => {
    let resolveSettings: ((value: { success: true; data: AppSettingsDto }) => void) | null = null;
    api.settings.getAppSettings.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSettings = resolve;
      }),
    );
    api.settings.getSettingsFileInfo.mockRejectedValueOnce(new Error('Path unavailable'));
    render(<SettingsJsonTab />);

    expect(screen.getByText('Loading...')).toBeInTheDocument();
    await act(async () => {
      resolveSettings?.({ success: true, data: buildAppSettings() });
    });

    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
  });

  it.each(['write', 'readback'])(
    'keeps edits made during the settings %s while applying saved preferences',
    async (step) => {
      const saved = buildAppSettings({ userPreferences: { laneNumber: 7 } });
      render(<SettingsJsonTab />);
      const editor = screen.getByLabelText('Settings Document');
      await waitFor(() => expect(editor).not.toHaveValue(''));
      let finish!: () => void;
      const delay = new Promise<void>((resolve) => {
        finish = resolve;
      });
      if (step === 'write') {
        api.settings.saveAppSettings.mockReturnValueOnce(delay.then(() => ({ success: true })));
      }
      api.settings.getAppSettings.mockImplementationOnce(async () => {
        if (step === 'readback') await delay;
        return { success: true, data: saved };
      });
      fireEvent.change(editor, { target: { value: JSON.stringify(saved) } });
      fireEvent.click(screen.getByText('Save JSON'));
      await waitFor(() => expect(api.settings.saveAppSettings).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(api.settings.getAppSettings).toHaveBeenCalledTimes(step === 'readback' ? 2 : 1));
      const next = JSON.stringify(buildAppSettings({ userPreferences: { laneNumber: 8 } }));
      fireEvent.change(editor, { target: { value: next } });
      await act(async () => finish());
      await waitFor(() => expect(usePreferencesStore.getState().laneNumber).toBe(7));
      expect(editor).toHaveValue(next);
      expect(api.settings.saveAppSettings).toHaveBeenCalledExactlyOnceWith({ settings: saved });
    },
  );

  it('saves the full settings document from the JSON tab', async () => {
    const updatedSettings = buildAppSettings({
      connection: {
        portName: 'COM9',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      userPreferences: {
        laneNumber: 9,
        competitionTypeId: 'standard',
        audioVolume: 60,
      },
    });
    api.settings.getAppSettings
      .mockResolvedValueOnce({ success: true, data: updatedSettings })
      .mockResolvedValueOnce({ success: true, data: updatedSettings });

    render(<SettingsJsonTab />);

    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify(updatedSettings, null, 2),
      },
    });

    fireEvent.click(screen.getByText('Save JSON'));

    await waitFor(() => {
      expect(api.settings.saveAppSettings).toHaveBeenCalled();
      expect(usePreferencesStore.getState().laneNumber).toBe(9);
    });
  });

  it.each([null, 'AIR_PISTOL_10M'] as const)(
    "keeps the running session's discipline when the saved preferred discipline is %s",
    async (preferredDiscipline) => {
      useSessionStore.setState({ currentSessionId: 'session-1', discipline: 'AIR_RIFLE_10M' });
      const savedSettings = buildAppSettings({
        userPreferences: { laneNumber: 3, discipline: preferredDiscipline },
      });
      api.settings.getAppSettings
        .mockResolvedValueOnce({ success: true, data: savedSettings })
        .mockResolvedValueOnce({ success: true, data: savedSettings });
      render(<SettingsJsonTab />);
      const textarea = await screen.findByLabelText('Settings Document');
      await waitFor(() => expect(textarea).not.toHaveValue(''));

      fireEvent.click(screen.getByText('Save JSON'));

      await waitFor(() => expect(usePreferencesStore.getState().laneNumber).toBe(3));
      expect(useSessionStore.getState().discipline).toBe('AIR_RIFLE_10M');
    },
  );

  it('reloads the JSON editor without applying settings to stores', async () => {
    const initialSettings = buildAppSettings();
    const reloadedSettings = buildAppSettings({
      userPreferences: { laneNumber: 9, audioVolume: 60 },
    });
    api.settings.getAppSettings
      .mockResolvedValueOnce({ success: true, data: initialSettings })
      .mockResolvedValueOnce({ success: true, data: reloadedSettings });

    render(<SettingsJsonTab />);

    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
    expect(textarea.value).toContain('"laneNumber": 1');

    fireEvent.click(screen.getByText('Reload'));

    await waitFor(() => {
      expect(textarea.value).toContain('"laneNumber": 9');
    });
    expect(usePreferencesStore.getState().laneNumber).toBe(1);
  });

  it('allows saving a JSON document without mqtt.laneId', async () => {
    const normalizedSettings = buildAppSettings({
      connection: {
        portName: 'COM9',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      userPreferences: {
        laneNumber: 9,
        competitionTypeId: 'standard',
        audioVolume: 60,
      },
    });
    const { laneId: _omittedLaneId, ...mqttWithoutLaneId } = normalizedSettings.mqtt;
    const editableSettings = { ...normalizedSettings, mqtt: mqttWithoutLaneId };
    api.settings.getAppSettings
      .mockResolvedValueOnce({ success: true, data: normalizedSettings })
      .mockResolvedValueOnce({ success: true, data: normalizedSettings });

    render(<SettingsJsonTab />);

    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify(editableSettings, null, 2),
      },
    });

    fireEvent.click(screen.getByText('Save JSON'));

    await waitFor(() => {
      expect(api.settings.saveAppSettings).toHaveBeenCalledWith({ settings: editableSettings });
      expect(usePreferencesStore.getState().laneNumber).toBe(9);
    });
  });

  it('treats an empty mqtt.laneId as auto-managed when saving JSON', async () => {
    const normalizedSettings = buildAppSettings({
      connection: {
        portName: 'COM9',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      userPreferences: {
        laneNumber: 9,
        competitionTypeId: 'standard',
        audioVolume: 60,
      },
    });
    const { laneId: _omittedLaneId, ...mqttWithoutLaneId } = normalizedSettings.mqtt;
    const editableSettings = {
      ...normalizedSettings,
      mqtt: { ...mqttWithoutLaneId, laneId: '' },
    };
    api.settings.getAppSettings
      .mockResolvedValueOnce({ success: true, data: normalizedSettings })
      .mockResolvedValueOnce({ success: true, data: normalizedSettings });
    api.settings.saveAppSettings.mockImplementationOnce(async (input) => {
      const result = settingsContract.procedures.saveAppSettings.input.safeParse(input);
      if (!result.success) {
        return {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: result.error.issues[0]?.message ?? 'Validation failed' },
        };
      }
      return { success: true };
    });

    render(<SettingsJsonTab />);

    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify(editableSettings, null, 2),
      },
    });

    fireEvent.click(screen.getByText('Save JSON'));

    await waitFor(() => {
      expect(api.settings.saveAppSettings).toHaveBeenCalledWith({
        settings: {
          ...normalizedSettings,
          mqtt: mqttWithoutLaneId,
        },
      });
      expect(usePreferencesStore.getState().laneNumber).toBe(9);
    });
  });

  it('routes parseable but incomplete JSON documents through settings validation instead of crashing in the editor', async () => {
    api.settings.saveAppSettings.mockImplementationOnce(async (input) => {
      const result = settingsContract.procedures.saveAppSettings.input.safeParse(input);
      if (!result.success) {
        return {
          success: false,
          error: { code: 'VALIDATION_ERROR', message: result.error.issues[0]?.message ?? 'Validation failed' },
        };
      }
      return { success: true };
    });

    render(<SettingsJsonTab />);

    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify(
          {
            printing: PrintSettingsSchema.parse({}),
            connection: buildAppSettings().connection,
            userPreferences: buildAppSettings().userPreferences,
          },
          null,
          2,
        ),
      },
    });

    fireEvent.click(screen.getByText('Save JSON'));

    await waitFor(() => {
      expect(api.settings.saveAppSettings).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('alert')).not.toHaveTextContent('Cannot read properties of undefined');
    });
  });

  it('does not overwrite user edits when the initial JSON load resolves after typing starts', async () => {
    let resolveSettings: ((value: { success: true; data: AppSettingsDto }) => void) | undefined;
    let resolveMetadata: ((value: { success: true; data: { path: string } }) => void) | undefined;

    api.settings.getAppSettings.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve;
        }),
    );
    api.settings.getSettingsFileInfo.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveMetadata = resolve;
        }),
    );

    render(<SettingsJsonTab />);

    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: '{\n  "userPreferences": {\n    "laneNumber": 9\n  }\n}',
      },
    });

    await act(async () => {
      resolveSettings?.({ success: true, data: buildAppSettings() });
      resolveMetadata?.({ success: true, data: { path: '/tmp/settings.json' } });
    });

    expect(textarea).toHaveValue('{\n  "userPreferences": {\n    "laneNumber": 9\n  }\n}');
  });

  it('still loads the JSON document when settings file metadata lookup fails', async () => {
    api.settings.getAppSettings.mockResolvedValueOnce({
      success: true,
      data: buildAppSettings({
        connection: {
          portName: 'COM9',
          manufacturer: 'KOHTO',
          deviceId: 'MT201',
          serialNumber: 'ABC123',
          vendorId: '0403',
          productId: '6001',
        },
        userPreferences: { laneNumber: 9, audioVolume: 60 },
      }),
    });
    api.settings.getSettingsFileInfo.mockRejectedValueOnce(new Error('Path unavailable'));

    render(<SettingsJsonTab />);

    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;

    await waitFor(() => {
      expect(textarea.value).toContain('"laneNumber": 9');
    });
  });

  it('shows the document of the newest reload when an earlier reload answers later', async () => {
    render(<SettingsJsonTab />);
    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toContain('"laneNumber": 1'));
    let answerFirst!: (value: { success: true; data: AppSettingsDto }) => void;
    api.settings.getAppSettings
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce({ success: true, data: buildAppSettings({ userPreferences: { laneNumber: 7 } }) });
    fireEvent.click(screen.getByText('Reload'));
    fireEvent.click(screen.getByText('Reload'));
    await waitFor(() => expect(textarea.value).toContain('"laneNumber": 7'));
    await act(async () =>
      answerFirst({ success: true, data: buildAppSettings({ userPreferences: { laneNumber: 3 } }) }),
    );
    expect(textarea.value).toContain('"laneNumber": 7');
  });
});
