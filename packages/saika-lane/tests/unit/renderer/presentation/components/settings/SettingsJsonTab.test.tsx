// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SettingsJsonTab } from '@/renderer/presentation/components/settings/SettingsJsonTab';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { settingsService } from '@/renderer/services/settingsService';
import { PrintSettingsSchema, settingsContract } from '@/shared/ipc/contracts';

vi.mock('@/renderer/services/settingsService', () => ({
  settingsService: {
    saveAppSettings: vi.fn().mockResolvedValue(undefined),
    getAppSettings: vi.fn().mockResolvedValue({
      connection: {
        portName: '',
        manufacturer: 'KOHTO',
        deviceId: '',
        serialNumber: '',
        vendorId: '',
        productId: '',
      },
      userPreferences: { laneNumber: 1, discipline: null, competitionTypeId: '', audioVolume: 50 },
      mqtt: {
        enabled: false,
        brokerUrl: '',
        laneAlias: '',
        autoConnect: false,
        laneId: '550e8400-e29b-41d4-a716-446655440000',
      },
    }),
    getSettingsFileInfo: vi.fn().mockResolvedValue({ path: '/tmp/settings.json' }),
  },
}));

const mockSaveAppSettings = vi.mocked(settingsService.saveAppSettings);
const mockGetAppSettings = vi.mocked(settingsService.getAppSettings);

describe('SettingsJsonTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.getState().resetSession();
    usePreferencesStore.getState().applyUserPreferences({ laneNumber: 1 });
  });

  it('shows the settings path placeholder while loading and Unavailable without metadata', async () => {
    let resolveSettings: ((value: Awaited<ReturnType<typeof settingsService.getAppSettings>>) => void) | null = null;
    mockGetAppSettings.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSettings = resolve;
      }),
    );
    vi.mocked(settingsService.getSettingsFileInfo).mockRejectedValueOnce(new Error('Path unavailable'));
    render(<SettingsJsonTab />);

    expect(screen.getByText('Loading...')).toBeInTheDocument();
    await act(async () => {
      resolveSettings?.(await settingsService.getAppSettings());
    });

    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
  });

  it.each(['write', 'readback'])(
    'keeps edits made during the settings %s while applying saved preferences',
    async (step) => {
      const original = await settingsService.getAppSettings();
      const saved = { ...original, userPreferences: { ...original.userPreferences, laneNumber: 7 } };
      render(<SettingsJsonTab />);
      const editor = screen.getByLabelText('Settings Document');
      await waitFor(() => expect(editor).not.toHaveValue(''));
      let finish!: () => void;
      const delay = new Promise<void>((resolve) => {
        finish = resolve;
      });
      if (step === 'write') mockSaveAppSettings.mockReturnValueOnce(delay);
      mockGetAppSettings.mockImplementationOnce(async () => {
        if (step === 'readback') await delay;
        return saved;
      });
      fireEvent.change(editor, { target: { value: JSON.stringify(saved) } });
      fireEvent.click(screen.getByText('Save JSON'));
      await waitFor(() => expect(mockGetAppSettings).toHaveBeenCalledTimes(step === 'readback' ? 3 : 2));
      const next = JSON.stringify({ ...saved, userPreferences: { ...saved.userPreferences, laneNumber: 8 } });
      fireEvent.change(editor, { target: { value: next } });
      await act(async () => finish());
      await waitFor(() => expect(usePreferencesStore.getState().laneNumber).toBe(7));
      expect(editor).toHaveValue(next);
      expect(mockSaveAppSettings).toHaveBeenCalledExactlyOnceWith({ settings: saved });
    },
  );

  it('saves the full settings document from the JSON tab', async () => {
    const updatedSettings = {
      printing: PrintSettingsSchema.parse({}),
      connection: {
        portName: 'COM9',
        manufacturer: 'KOHTO' as const,
        deviceId: 'MT201',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      userPreferences: {
        laneNumber: 9,
        discipline: null,
        competitionTypeId: 'standard',
        audioVolume: 60,
      },
      mqtt: {
        enabled: false,
        brokerUrl: '',
        laneAlias: '',
        autoConnect: false,
        laneId: '550e8400-e29b-41d4-a716-446655440000',
      },
    };
    mockGetAppSettings.mockResolvedValueOnce(updatedSettings).mockResolvedValueOnce(updatedSettings);

    render(<SettingsJsonTab />);

    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify(updatedSettings, null, 2),
      },
    });

    fireEvent.click(screen.getByText('Save JSON'));

    await waitFor(() => {
      expect(mockSaveAppSettings).toHaveBeenCalled();
      expect(usePreferencesStore.getState().laneNumber).toBe(9);
    });
  });

  it.each([null, 'AIR_PISTOL_10M'] as const)(
    "keeps the running session's discipline when the saved preferred discipline is %s",
    async (preferredDiscipline) => {
      useSessionStore.setState({ currentSessionId: 'session-1', discipline: 'AIR_RIFLE_10M' });
      const savedSettings = {
        printing: PrintSettingsSchema.parse({}),
        connection: {
          portName: '',
          manufacturer: 'KOHTO' as const,
          deviceId: '',
          serialNumber: '',
          vendorId: '',
          productId: '',
        },
        userPreferences: { laneNumber: 3, discipline: preferredDiscipline, competitionTypeId: '', audioVolume: 50 },
        mqtt: {
          enabled: false,
          brokerUrl: '',
          laneAlias: '',
          autoConnect: false,
          laneId: '550e8400-e29b-41d4-a716-446655440000',
        },
      };
      mockGetAppSettings.mockResolvedValueOnce(savedSettings).mockResolvedValueOnce(savedSettings);
      render(<SettingsJsonTab />);
      const textarea = await screen.findByLabelText('Settings Document');
      await waitFor(() => expect(textarea).not.toHaveValue(''));

      fireEvent.click(screen.getByText('Save JSON'));

      await waitFor(() => expect(usePreferencesStore.getState().laneNumber).toBe(3));
      expect(useSessionStore.getState().discipline).toBe('AIR_RIFLE_10M');
    },
  );

  it('reloads the JSON editor without applying settings to stores', async () => {
    const reloadedSettings = {
      printing: PrintSettingsSchema.parse({}),
      connection: {
        portName: '',
        manufacturer: 'KOHTO' as const,
        deviceId: '',
        serialNumber: '',
        vendorId: '',
        productId: '',
      },
      userPreferences: {
        laneNumber: 9,
        discipline: null,
        competitionTypeId: '',
        audioVolume: 60,
      },
      mqtt: {
        enabled: false,
        brokerUrl: '',
        laneAlias: '',
        autoConnect: false,
        laneId: '550e8400-e29b-41d4-a716-446655440000',
      },
    };
    mockGetAppSettings.mockResolvedValueOnce({
      printing: PrintSettingsSchema.parse({}),
      connection: {
        portName: '',
        manufacturer: 'KOHTO',
        deviceId: '',
        serialNumber: '',
        vendorId: '',
        productId: '',
      },
      userPreferences: {
        laneNumber: 1,
        discipline: null,
        competitionTypeId: '',
        audioVolume: 50,
      },
      mqtt: {
        enabled: false,
        brokerUrl: '',
        laneAlias: '',
        autoConnect: false,
        laneId: '550e8400-e29b-41d4-a716-446655440000',
      },
    });
    mockGetAppSettings.mockResolvedValueOnce(reloadedSettings);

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
    const editableSettings = {
      printing: PrintSettingsSchema.parse({}),
      connection: {
        portName: 'COM9',
        manufacturer: 'KOHTO' as const,
        deviceId: 'MT201',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      userPreferences: {
        laneNumber: 9,
        discipline: null,
        competitionTypeId: 'standard',
        audioVolume: 60,
      },
      mqtt: {
        enabled: false,
        brokerUrl: '',
        laneAlias: '',
        autoConnect: false,
      },
    };
    const normalizedSettings = {
      ...editableSettings,
      mqtt: {
        ...editableSettings.mqtt,
        laneId: '550e8400-e29b-41d4-a716-446655440000',
      },
    };
    mockGetAppSettings.mockResolvedValueOnce(normalizedSettings).mockResolvedValueOnce(normalizedSettings);

    render(<SettingsJsonTab />);

    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify(editableSettings, null, 2),
      },
    });

    fireEvent.click(screen.getByText('Save JSON'));

    await waitFor(() => {
      expect(mockSaveAppSettings).toHaveBeenCalledWith({ settings: editableSettings });
      expect(usePreferencesStore.getState().laneNumber).toBe(9);
    });
  });

  it('treats an empty mqtt.laneId as auto-managed when saving JSON', async () => {
    const editableSettings = {
      printing: PrintSettingsSchema.parse({}),
      connection: {
        portName: 'COM9',
        manufacturer: 'KOHTO' as const,
        deviceId: 'MT201',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      userPreferences: {
        laneNumber: 9,
        discipline: null,
        competitionTypeId: 'standard',
        audioVolume: 60,
      },
      mqtt: {
        enabled: false,
        brokerUrl: '',
        laneAlias: '',
        autoConnect: false,
        laneId: '',
      },
    };
    const normalizedSettings = {
      ...editableSettings,
      mqtt: {
        ...editableSettings.mqtt,
        laneId: '550e8400-e29b-41d4-a716-446655440000',
      },
    };
    mockGetAppSettings.mockResolvedValueOnce(normalizedSettings).mockResolvedValueOnce(normalizedSettings);
    mockSaveAppSettings.mockImplementationOnce(async (input) => {
      const result = settingsContract.procedures.saveAppSettings.input.safeParse(input);
      if (!result.success) {
        throw new Error(result.error.issues[0]?.message ?? 'Validation failed');
      }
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
      expect(mockSaveAppSettings).toHaveBeenCalledWith({
        settings: {
          ...editableSettings,
          mqtt: {
            enabled: false,
            brokerUrl: '',
            laneAlias: '',
            autoConnect: false,
          },
        },
      });
      expect(usePreferencesStore.getState().laneNumber).toBe(9);
    });
  });

  it('routes parseable but incomplete JSON documents through settings validation instead of crashing in the editor', async () => {
    mockSaveAppSettings.mockImplementationOnce(async (input) => {
      const result = settingsContract.procedures.saveAppSettings.input.safeParse(input);
      if (!result.success) {
        throw new Error(result.error.issues[0]?.message ?? 'Validation failed');
      }
    });

    render(<SettingsJsonTab />);

    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: JSON.stringify(
          {
            printing: PrintSettingsSchema.parse({}),
            connection: {
              portName: '',
              manufacturer: 'KOHTO',
              deviceId: '',
              serialNumber: '',
              vendorId: '',
              productId: '',
            },
            userPreferences: {
              laneNumber: 1,
              discipline: null,
              competitionTypeId: '',
              audioVolume: 50,
            },
          },
          null,
          2,
        ),
      },
    });

    fireEvent.click(screen.getByText('Save JSON'));

    await waitFor(() => {
      expect(mockSaveAppSettings).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('alert')).not.toHaveTextContent('Cannot read properties of undefined');
    });
  });

  it('does not overwrite user edits when the initial JSON load resolves after typing starts', async () => {
    let resolveSettings: ((value: Awaited<ReturnType<typeof settingsService.getAppSettings>>) => void) | undefined;
    let resolveMetadata: ((value: Awaited<ReturnType<typeof settingsService.getSettingsFileInfo>>) => void) | undefined;

    mockGetAppSettings.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve;
        }),
    );
    vi.mocked(settingsService.getSettingsFileInfo).mockImplementationOnce(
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
      resolveSettings?.({
        printing: PrintSettingsSchema.parse({}),
        connection: {
          portName: '',
          manufacturer: 'KOHTO',
          deviceId: '',
          serialNumber: '',
          vendorId: '',
          productId: '',
        },
        userPreferences: {
          laneNumber: 1,
          discipline: null,
          competitionTypeId: '',
          audioVolume: 50,
        },
        mqtt: {
          enabled: false,
          brokerUrl: '',
          laneAlias: '',
          autoConnect: false,
          laneId: '550e8400-e29b-41d4-a716-446655440000',
        },
      });
      resolveMetadata?.({ path: '/tmp/settings.json' });
    });

    expect(textarea).toHaveValue('{\n  "userPreferences": {\n    "laneNumber": 9\n  }\n}');
  });

  it('still loads the JSON document when settings file metadata lookup fails', async () => {
    mockGetAppSettings.mockResolvedValueOnce({
      printing: PrintSettingsSchema.parse({}),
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
        discipline: null,
        competitionTypeId: '',
        audioVolume: 60,
      },
      mqtt: {
        enabled: false,
        brokerUrl: '',
        laneAlias: '',
        autoConnect: false,
        laneId: '550e8400-e29b-41d4-a716-446655440000',
      },
    });
    vi.mocked(settingsService.getSettingsFileInfo).mockRejectedValueOnce(new Error('Path unavailable'));

    render(<SettingsJsonTab />);

    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;

    await waitFor(() => {
      expect(textarea.value).toContain('"laneNumber": 9');
    });
  });

  it('shows the document of the newest reload when an earlier reload answers later', async () => {
    const settings = await mockGetAppSettings();
    render(<SettingsJsonTab />);
    const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toContain('"laneNumber": 1'));
    let answerFirst!: (value: typeof settings) => void;
    mockGetAppSettings
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce({ ...settings, userPreferences: { ...settings.userPreferences, laneNumber: 7 } });
    fireEvent.click(screen.getByText('Reload'));
    fireEvent.click(screen.getByText('Reload'));
    await waitFor(() => expect(textarea.value).toContain('"laneNumber": 7'));
    await act(async () =>
      answerFirst({ ...settings, userPreferences: { ...settings.userPreferences, laneNumber: 3 } }),
    );
    expect(textarea.value).toContain('"laneNumber": 7');
  });
});
