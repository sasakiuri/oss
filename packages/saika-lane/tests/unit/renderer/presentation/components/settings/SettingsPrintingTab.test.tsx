// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { SettingsPrintingTab } from '@/renderer/presentation/components/settings/SettingsPrintingTab';
import { useSettingsPrintingTab } from '@/renderer/presentation/components/settings/useSettingsPrintingTab';
import type { PrintSettingsDto } from '@/shared/ipc/contracts';

import {
  buildAppSettings,
  installMockElectronAPI,
  type MockedElectronAPI,
} from '../../../../../helpers/mockElectronAPI';

describe('SettingsPrintingTab', () => {
  let api: MockedElectronAPI;

  beforeEach(() => {
    api = installMockElectronAPI();
    api.settings.getAppSettings.mockResolvedValue({ success: true, data: buildAppSettings() });
    api.settings.savePrintSettings.mockResolvedValue({ success: true });
    api.report.listPrinters.mockResolvedValue({
      success: true,
      data: [{ name: 'queue-1', displayName: 'Office printer' }],
    });
  });

  it('saves the selected queue and all options and restores them when reopened', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<SettingsPrintingTab />);
    await user.selectOptions(await screen.findByLabelText('Printer'), 'queue-1');
    await user.selectOptions(screen.getByLabelText('Paper Size'), 'Letter');
    await user.selectOptions(screen.getByLabelText('Orientation'), 'true');
    fireEvent.change(screen.getByLabelText('Copies'), { target: { value: '3' } });
    await user.selectOptions(screen.getByLabelText('Color'), 'true');
    await user.selectOptions(screen.getByLabelText('Two-sided Printing'), 'shortEdge');
    await user.click(screen.getByText('Save Printing Settings'));
    const saved: PrintSettingsDto = {
      deviceName: 'queue-1',
      pageSize: 'Letter',
      landscape: true,
      copies: 3,
      color: true,
      duplexMode: 'shortEdge',
    };
    expect(api.settings.savePrintSettings).toHaveBeenCalledWith({ settings: saved });
    expect(await screen.findByRole('status')).toHaveTextContent('Printing settings saved.');
    unmount();
    api.settings.getAppSettings.mockResolvedValue({ success: true, data: buildAppSettings({ printing: saved }) });
    render(<SettingsPrintingTab />);
    expect(await screen.findByLabelText('Printer')).toHaveValue('queue-1');
    expect(screen.getByLabelText('Copies')).toHaveValue(3);
  });

  it('retains a missing selection and lets the user return to Preview', async () => {
    api.settings.getAppSettings.mockResolvedValue({
      success: true,
      data: buildAppSettings({ printing: { deviceName: 'missing' } }),
    });
    render(<SettingsPrintingTab />);
    expect(await screen.findByLabelText('Printer')).toHaveValue('missing');
    expect(screen.getByText('Save Printing Settings')).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Printer'), '');
    await userEvent.click(screen.getByText('Save Printing Settings'));
    expect(api.settings.savePrintSettings).toHaveBeenCalledWith({
      settings: expect.objectContaining({ deviceName: '' }),
    });
  });

  it('refreshes printers without discarding unsaved options and displays save failures', async () => {
    render(<SettingsPrintingTab />);
    await userEvent.selectOptions(await screen.findByLabelText('Printer'), 'queue-1');
    fireEvent.change(screen.getByLabelText('Copies'), { target: { value: '2' } });
    api.report.listPrinters.mockRejectedValueOnce(new Error('Printer service unavailable'));
    await userEvent.click(screen.getByText('Refresh Printers'));
    expect(await screen.findByText(/Failed to load printers/)).toBeInTheDocument();
    await userEvent.click(screen.getByText('Refresh Printers'));
    expect(screen.getByLabelText('Copies')).toHaveValue(2);
    api.settings.savePrintSettings.mockRejectedValueOnce(new Error('Disk full'));
    await userEvent.click(screen.getByText('Save Printing Settings'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Disk full');
    expect(screen.queryByText('Printing settings saved.')).not.toBeInTheDocument();
  });

  it('does not enable saving if settings could not be loaded', async () => {
    api.settings.getAppSettings.mockRejectedValue(new Error('Read failed'));
    render(<SettingsPrintingTab />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Failed to load printing settings'));
    expect(screen.queryByText('Save Printing Settings')).not.toBeInTheDocument();
  });

  it('keeps the printers of the newest refresh when an earlier one answers later', async () => {
    const { result } = renderHook(() => useSettingsPrintingTab());
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    let answerFirst!: (response: { success: true; data: { name: string; displayName: string }[] }) => void;
    api.report.listPrinters
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce({ success: true, data: [{ name: 'queue-new', displayName: 'New printer' }] });
    act(() => result.current.refresh());
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.printers).toEqual([{ name: 'queue-new', displayName: 'New printer' }]));
    await act(async () => answerFirst({ success: true, data: [{ name: 'queue-old', displayName: 'Old printer' }] }));
    expect(result.current.printers).toEqual([{ name: 'queue-new', displayName: 'New printer' }]);
    expect(result.current.refreshing).toBe(false);
  });
});
