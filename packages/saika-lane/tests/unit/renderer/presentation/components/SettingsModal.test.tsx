// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SettingsModal, type SettingsModalProps } from '@/renderer/presentation/components/SettingsModal';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';

import {
  buildAppSettings,
  buildUpdateState,
  installMockElectronAPI,
  type MockedElectronAPI,
} from '../../../../helpers/mockElectronAPI';

// Mock lucide-react icons
vi.mock('lucide-react', () => ({
  X: ({ size, ...props }: { size?: number } & Record<string, unknown>) => (
    <svg data-testid="x-icon" width={size} height={size} {...props} />
  ),
  Volume2: ({ size, ...props }: { size?: number } & Record<string, unknown>) => (
    <svg data-testid="volume2-icon" width={size} height={size} {...props} />
  ),
}));

// Mock useAudioPlayback
const mockPlayTestSound = vi.fn();
vi.mock('@/renderer/presentation/hooks/useAudioPlayback', () => ({
  useAudioPlayback: () => ({
    playShotSound: vi.fn(),
    playTestSound: mockPlayTestSound,
  }),
}));

// Mock SettingsConnectionTab
vi.mock('@/renderer/presentation/components/settings/ShotTimingSettingsPanel', () => ({
  ShotTimingSettingsPanel: () => <div data-testid="shot-timing-settings">Shot timing</div>,
}));

vi.mock('@/renderer/presentation/components/settings/SettingsConnectionTab', () => ({
  SettingsConnectionTab: () => <div data-testid="settings-connection-tab">ConnectionTab</div>,
}));

// Mock SettingsTargetTab
vi.mock('@/renderer/presentation/components/settings/SettingsTargetTab', () => ({
  SettingsTargetTab: () => <div data-testid="settings-target-tab">TargetTab</div>,
}));

describe('SettingsModal', () => {
  const mockOnClose = vi.fn();
  let api: MockedElectronAPI;

  beforeEach(() => {
    vi.clearAllMocks();
    api = installMockElectronAPI();
    api.settings.saveUserPreferences.mockResolvedValue({ success: true });
    api.settings.getUserPreferences.mockResolvedValue({ success: true, data: { laneNumber: 1 } });
    api.settings.saveConnectionSettings.mockResolvedValue({ success: true });
    api.settings.saveAppSettings.mockResolvedValue({ success: true });
    api.settings.getAppSettings.mockResolvedValue({ success: true, data: buildAppSettings() });
    api.updates.getUpdateState.mockResolvedValue({
      success: true,
      data: buildUpdateState({ currentVersion: '0.2.1' }),
    });
    api.updates.checkForUpdates.mockResolvedValue({
      success: true,
      data: buildUpdateState({ currentVersion: '0.2.1', status: 'checking', canCheckForUpdates: false }),
    });
    // Reset store
    useSessionStore.getState().resetSession();
    usePreferencesStore.getState().applyUserPreferences({ laneNumber: 1 });
  });

  // The update subscription reads its initial state on mount, including when the dialog starts closed.
  function renderSettings(props: Partial<SettingsModalProps> = {}) {
    return act(async () => render(<SettingsModal isOpen onClose={mockOnClose} {...props} />));
  }

  describe('show/hide', () => {
    it('renders nothing when isOpen=false', async () => {
      const { container } = await renderSettings({ isOpen: false });

      expect(container.innerHTML).toBe('');
    });

    it('renders the modal when isOpen=true', async () => {
      await renderSettings();

      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('displays the Settings title', async () => {
      await renderSettings();

      expect(screen.getByText('Settings')).toBeInTheDocument();
    });
  });

  describe('tab structure', () => {
    it('lists the tabs in order with the active and inactive styles; Vista has no hover style', async () => {
      const { unmount } = await renderSettings();
      const tabBar = screen.getByRole('button', { name: 'General' }).parentElement!;
      const active = 'border-b-2 border-blue-400 text-blue-400';

      expect([...tabBar.children].map((tab) => [tab.textContent, tab.className])).toEqual([
        ['General', `px-4 py-2 text-sm font-medium transition-colors ${active}`],
        ['Target', 'px-4 py-2 text-sm font-medium transition-colors text-zinc-400 hover:text-zinc-200'],
        ['Connection', 'px-4 py-2 text-sm font-medium transition-colors text-zinc-400 hover:text-zinc-200'],
        ['MQTT', 'px-4 py-2 text-sm font-medium transition-colors text-zinc-400 hover:text-zinc-200'],
        ['Printing', 'px-4 py-2 text-sm font-medium transition-colors text-zinc-400 hover:text-zinc-200'],
        ['Vista', 'px-4 py-2 text-sm font-medium text-zinc-400'],
        ['JSON', 'px-4 py-2 text-sm font-medium transition-colors text-zinc-400 hover:text-zinc-200'],
      ]);
      expect([...tabBar.children].every((tab) => tab.tagName === 'BUTTON' && !tab.hasAttribute('type'))).toBe(true);
      unmount();

      await renderSettings({ initialTab: 'vista' });
      expect(screen.getByRole('button', { name: 'Vista' })).toHaveClass(`px-4 py-2 text-sm font-medium ${active}`, {
        exact: true,
      });
      expect(screen.getByRole('button', { name: 'General' })).toHaveClass(
        'px-4 py-2 text-sm font-medium transition-colors text-zinc-400 hover:text-zinc-200',
        { exact: true },
      );
      await screen.findByRole('alert');
    });

    it('displays all tabs including JSON', async () => {
      await renderSettings();

      expect(screen.getByText('General')).toBeInTheDocument();
      expect(screen.getByText('Target')).toBeInTheDocument();
      expect(screen.getByText('Connection')).toBeInTheDocument();
      expect(screen.getByText('MQTT')).toBeInTheDocument();
      expect(screen.getByText('JSON')).toBeInTheDocument();
    });

    it('General tab is active by default', async () => {
      await renderSettings();

      const generalTab = screen.getByText('General');
      expect(generalTab).toHaveClass('text-blue-400');

      const targetTab = screen.getByText('Target');
      expect(targetTab).toHaveClass('text-zinc-400');

      const connectionTab = screen.getByText('Connection');
      expect(connectionTab).toHaveClass('text-zinc-400');
    });

    it('clicking the Target tab displays SettingsTargetTab', async () => {
      await renderSettings();

      fireEvent.click(screen.getByText('Target'));

      expect(screen.getByTestId('settings-target-tab')).toBeInTheDocument();
      // General content should not be visible
      expect(screen.queryByLabelText('Lane Number')).not.toBeInTheDocument();
    });

    it('clicking the Connection tab displays Connection content', async () => {
      await renderSettings();

      fireEvent.click(screen.getByText('Connection'));

      expect(screen.getByTestId('settings-connection-tab')).toBeInTheDocument();
      // General content should not be visible
      expect(screen.queryByLabelText('Lane Number')).not.toBeInTheDocument();
    });

    it('clicking the General tab returns to General content', async () => {
      await renderSettings();

      // Switch to Connection
      fireEvent.click(screen.getByText('Connection'));
      expect(screen.queryByLabelText('Lane Number')).not.toBeInTheDocument();

      // Switch back to General
      fireEvent.click(screen.getByText('General'));
      expect(screen.getByLabelText('Lane Number')).toBeInTheDocument();
    });

    it('Target tab is active when initialTab="target"', async () => {
      await renderSettings({ initialTab: 'target' });

      const targetTab = screen.getByText('Target');
      expect(targetTab).toHaveClass('text-blue-400');

      expect(screen.getByTestId('settings-target-tab')).toBeInTheDocument();
      expect(screen.queryByLabelText('Lane Number')).not.toBeInTheDocument();
    });

    it('Connection tab is active when initialTab="connection"', async () => {
      await renderSettings({ initialTab: 'connection' });

      const connectionTab = screen.getByText('Connection');
      expect(connectionTab).toHaveClass('text-blue-400');

      expect(screen.getByTestId('settings-connection-tab')).toBeInTheDocument();
      expect(screen.queryByLabelText('Lane Number')).not.toBeInTheDocument();
    });

    it('General tab is the default when initialTab is not specified', async () => {
      await renderSettings();

      const generalTab = screen.getByText('General');
      expect(generalTab).toHaveClass('text-blue-400');

      expect(screen.getByLabelText('Lane Number')).toBeInTheDocument();
    });

    it('resets to initialTab when the modal is reopened', async () => {
      const { rerender } = await renderSettings({ initialTab: 'target' });

      // Switch to Connection tab
      fireEvent.click(screen.getByText('Connection'));
      expect(screen.getByTestId('settings-connection-tab')).toBeInTheDocument();

      // Close and reopen
      rerender(<SettingsModal isOpen={false} onClose={mockOnClose} initialTab="target" />);
      rerender(<SettingsModal isOpen={true} onClose={mockOnClose} initialTab="target" />);

      // Should be back on Target tab (per initialTab)
      const targetTab = screen.getByText('Target');
      expect(targetTab).toHaveClass('text-blue-400');
      expect(screen.getByTestId('settings-target-tab')).toBeInTheDocument();
      expect(screen.queryByTestId('settings-connection-tab')).not.toBeInTheDocument();
    });

    it('SettingsConnectionTab is rendered when the Connection tab is displayed', async () => {
      await renderSettings();

      fireEvent.click(screen.getByText('Connection'));

      expect(screen.getByTestId('settings-connection-tab')).toBeInTheDocument();
      expect(screen.getByText('ConnectionTab')).toBeInTheDocument();
    });

    it('shows each tab with its own panel; Connection shows the connection, then shot timing', async () => {
      await renderSettings();
      const content = () => screen.getByRole('button', { name: 'General' }).parentElement!.nextElementSibling!;

      expect(content()).toContainElement(screen.getByLabelText('Lane Number'));

      fireEvent.click(screen.getByRole('button', { name: 'Target' }));
      expect([...content().children].map((panel) => panel.getAttribute('data-testid'))).toEqual([
        'settings-target-tab',
      ]);

      fireEvent.click(screen.getByRole('button', { name: 'Connection' }));
      expect([...content().children].map((panel) => panel.getAttribute('data-testid'))).toEqual([
        'settings-connection-tab',
        'shot-timing-settings',
      ]);

      fireEvent.click(screen.getByRole('button', { name: 'MQTT' }));
      expect(content()).toContainElement(await screen.findByLabelText('Enable MQTT'));

      fireEvent.click(screen.getByRole('button', { name: 'Printing' }));
      expect(content()).toContainElement(await screen.findByText('System printers'));

      fireEvent.click(screen.getByRole('button', { name: 'Vista' }));
      expect(content()).toContainElement(await screen.findByRole('region', { name: 'Saika Vista sharing' }));

      fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
      expect(content()).toContainElement(await screen.findByLabelText('Settings Document'));
      await screen.findByText('/tmp/settings.json');
    });

    it('JSON tab displays settings document metadata', async () => {
      await renderSettings();

      fireEvent.click(screen.getByText('JSON'));

      expect(await screen.findByText('/tmp/settings.json')).toBeInTheDocument();
      expect(screen.getByLabelText('Settings Document')).toBeInTheDocument();
    });
  });

  describe('application update section', () => {
    it('keeps a failed update action message when switching tabs and back', async () => {
      api.updates.checkForUpdates.mockRejectedValueOnce(new Error('IPC failed'));
      await renderSettings();
      fireEvent.click(await screen.findByText('Check for Updates'));
      expect(await screen.findByText('IPC failed')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Target' }));
      fireEvent.click(screen.getByRole('button', { name: 'General' }));

      expect(screen.getByText('IPC failed')).toBeInTheDocument();
    });
  });

  describe('json editing', () => {
    it('clears a JSON load error when the lane number changes while the tab is open', async () => {
      api.settings.getAppSettings.mockRejectedValueOnce(new Error('read failed'));
      await renderSettings({ initialTab: 'json' });
      expect(await screen.findByText('read failed')).toBeInTheDocument();

      act(() => {
        usePreferencesStore.getState().applyUserPreferences({ laneNumber: 5 });
      });

      expect(screen.queryByText('read failed')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'JSON' })).toHaveClass('text-blue-400');
    });

    it('clears the previous JSON document when reopening the tab and the next load fails', async () => {
      const { rerender } = await renderSettings({ initialTab: 'json' });

      const textarea = (await screen.findByLabelText('Settings Document')) as HTMLTextAreaElement;
      expect(textarea.value).toContain('"laneNumber": 1');
      expect(screen.getByText('/tmp/settings.json')).toBeInTheDocument();

      rerender(<SettingsModal isOpen={false} onClose={mockOnClose} initialTab="json" />);

      api.settings.getAppSettings.mockRejectedValueOnce(new Error('Load failed'));

      rerender(<SettingsModal isOpen={true} onClose={mockOnClose} initialTab="json" />);

      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Load failed');
      });

      expect(screen.getByLabelText('Settings Document')).toHaveValue('');
      expect(screen.getByText('Loading...')).toBeInTheDocument();
    });
  });

  describe('cancel/close', () => {
    it('calls onClose when the Cancel button is clicked', async () => {
      await renderSettings();

      fireEvent.click(screen.getByText('Cancel'));

      expect(mockOnClose).toHaveBeenCalledTimes(1);
    });

    it('calls onClose when the X button is clicked', async () => {
      await renderSettings();

      fireEvent.click(screen.getByLabelText('Close'));

      expect(mockOnClose).toHaveBeenCalledTimes(1);
    });

    it('calls onClose when the backdrop is clicked', async () => {
      await renderSettings();

      const backdrop = screen.getByRole('dialog');
      fireEvent.click(backdrop);

      expect(mockOnClose).toHaveBeenCalledTimes(1);
    });

    it('calls onClose when Escape is pressed, also outside the main screen', async () => {
      await renderSettings({ initialTab: 'mqtt' });

      fireEvent.keyDown(document, { key: 'Escape' });

      expect(mockOnClose).toHaveBeenCalledTimes(1);
    });

    it('does not listen for Escape while closed', async () => {
      await renderSettings({ isOpen: false });

      fireEvent.keyDown(document, { key: 'Escape' });

      expect(mockOnClose).not.toHaveBeenCalled();
    });

    it('does not call onClose when clicking inside the modal', async () => {
      await renderSettings();

      // Click on the settings title inside the modal (not the backdrop)
      fireEvent.click(screen.getByText('Settings'));

      expect(mockOnClose).not.toHaveBeenCalled();
    });
  });

  describe('accessibility', () => {
    it('has the dialog role', async () => {
      await renderSettings();

      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('has aria-modal=true', async () => {
      await renderSettings();

      expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
    });

    it('moves focus into the dialog when it opens and back when it closes', async () => {
      const opener = document.createElement('button');
      document.body.append(opener);
      opener.focus();
      const { rerender } = await renderSettings();

      expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);

      rerender(<SettingsModal isOpen={false} onClose={mockOnClose} />);
      expect(opener).toHaveFocus();
      opener.remove();
    });

    it('keeps Tab focus inside the dialog', async () => {
      await renderSettings();
      const dialog = screen.getByRole('dialog');
      const focusable = [...dialog.querySelectorAll<HTMLElement>('button, input')];
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;

      last.focus();
      fireEvent.keyDown(document, { key: 'Tab' });
      expect(first).toHaveFocus();

      fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
      expect(last).toHaveFocus();
    });

    it('aria-labelledby references the title', async () => {
      await renderSettings();

      const dialog = screen.getByRole('dialog');
      const titleId = dialog.getAttribute('aria-labelledby');
      expect(titleId).toBe('settings-title');

      const title = document.getElementById(titleId!);
      expect(title?.textContent).toBe('Settings');
    });
  });

  describe('state reset on reopen', () => {
    it('maintains the active tab when laneNumber changes while the modal is open', async () => {
      const { rerender } = await renderSettings();

      // Switch to Connection tab
      fireEvent.click(screen.getByText('Connection'));
      expect(screen.getByTestId('settings-connection-tab')).toBeInTheDocument();

      // Simulate laneNumber change in store (triggers re-render)
      act(() => {
        usePreferencesStore.getState().applyUserPreferences({ laneNumber: 99 });
      });
      rerender(<SettingsModal isOpen={true} onClose={mockOnClose} />);

      // Active tab should still be Connection, not reset to General
      expect(screen.getByTestId('settings-connection-tab')).toBeInTheDocument();
      expect(screen.queryByLabelText('Lane Number')).not.toBeInTheDocument();
    });

    it('resets input value to store value when the modal is reopened', async () => {
      usePreferencesStore.getState().applyUserPreferences({ laneNumber: 10 });

      const { rerender } = await renderSettings();

      // Change the value
      const input = screen.getByLabelText('Lane Number') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '99' } });
      expect(input.value).toBe('99');

      // Close and reopen
      rerender(<SettingsModal isOpen={false} onClose={mockOnClose} />);
      rerender(<SettingsModal isOpen={true} onClose={mockOnClose} />);

      const resetInput = screen.getByLabelText('Lane Number') as HTMLInputElement;
      expect(resetInput.value).toBe('10');
    });

    it('keeps the General draft and its save error when switching tabs and back', async () => {
      api.settings.saveUserPreferences.mockRejectedValueOnce(new Error('Save failed'));
      await renderSettings();
      fireEvent.change(screen.getByLabelText('Lane Number'), { target: { value: '9' } });
      fireEvent.change(screen.getByLabelText('Shot Sound Volume'), { target: { value: '80' } });
      fireEvent.click(screen.getByText('Save'));
      expect(await screen.findByText('Save failed')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Target' }));
      fireEvent.click(screen.getByRole('button', { name: 'General' }));

      expect(screen.getByLabelText('Lane Number')).toHaveValue(9);
      expect(screen.getByLabelText('Shot Sound Volume')).toHaveValue('80');
      expect(screen.getByText('80%')).toBeInTheDocument();
      expect(screen.getByText('Save failed')).toBeInTheDocument();
    });

    it('clears the save error and the update action error when the modal is reopened', async () => {
      api.settings.saveUserPreferences.mockRejectedValueOnce(new Error('Save failed'));
      api.updates.checkForUpdates.mockRejectedValueOnce(new Error('IPC failed'));
      const { rerender } = await renderSettings();
      fireEvent.click(screen.getByText('Save'));
      fireEvent.click(screen.getByText('Check for Updates'));
      expect(await screen.findByText('Save failed')).toBeInTheDocument();
      expect(await screen.findByText('IPC failed')).toBeInTheDocument();

      rerender(<SettingsModal isOpen={false} onClose={mockOnClose} />);
      rerender(<SettingsModal isOpen={true} onClose={mockOnClose} />);

      expect(screen.queryByText('Save failed')).not.toBeInTheDocument();
      expect(screen.queryByText('IPC failed')).not.toBeInTheDocument();
    });

    it('replaces the draft and clears both errors when the saved preferences change while open', async () => {
      api.settings.saveUserPreferences.mockRejectedValueOnce(new Error('Save failed'));
      api.updates.checkForUpdates.mockRejectedValueOnce(new Error('IPC failed'));
      await renderSettings();
      fireEvent.change(screen.getByLabelText('Lane Number'), { target: { value: '9' } });
      fireEvent.change(screen.getByLabelText('Shot Sound Volume'), { target: { value: '80' } });
      fireEvent.click(screen.getByText('Save'));
      fireEvent.click(screen.getByText('Check for Updates'));
      expect(await screen.findByText('Save failed')).toBeInTheDocument();
      expect(await screen.findByText('IPC failed')).toBeInTheDocument();

      act(() => {
        usePreferencesStore.getState().applyUserPreferences({ laneNumber: 4 });
      });

      expect(screen.getByLabelText('Lane Number')).toHaveValue(4);
      expect(screen.getByLabelText('Shot Sound Volume')).toHaveValue('50');
      expect(screen.queryByText('Save failed')).not.toBeInTheDocument();
      expect(screen.queryByText('IPC failed')).not.toBeInTheDocument();
    });
  });
});
