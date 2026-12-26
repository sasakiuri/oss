// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SettingsConnectionTab } from '@/renderer/presentation/components/settings/SettingsConnectionTab';
import type { UseConnectionResult } from '@/renderer/presentation/hooks/useConnection';
import { useConnection } from '@/renderer/presentation/hooks/useConnection';
import { usePortList } from '@/renderer/presentation/hooks/usePortList';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import type { ConnectionSettingsDto, TargetDeviceDto } from '@/shared/ipc/contracts';

import { kohto, pistol, redDot, listed } from '../../../../../helpers/connectionDevices';
import { buildAppSettings, installMockElectronAPI } from '../../../../../helpers/mockElectronAPI';

// ============================================================
// Mocks
// ============================================================

const mockConnect = vi.fn().mockResolvedValue(true);
const mockDisconnect = vi.fn().mockResolvedValue(undefined);
const mockClearError = vi.fn();

const defaultConnectionResult: UseConnectionResult = {
  status: 'disconnected',
  connect: mockConnect,
  disconnect: mockDisconnect,
  isConnecting: false,
  isDisconnecting: false,
  error: null,
  clearError: mockClearError,
};

vi.mock('@/renderer/presentation/hooks/useConnection', () => ({
  useConnection: vi.fn(() => defaultConnectionResult),
}));

const mockRefreshPorts = vi.fn();
const defaultPortListResult: ReturnType<typeof usePortList> = {
  ports: [
    { path: '/dev/ttyUSB0', manufacturer: 'FTDI', serialNumber: 'ABC123', vendorId: '0403', productId: '6001' },
    { path: '/dev/ttyUSB1', manufacturer: 'FTDI', serialNumber: 'DEF456', vendorId: '0403', productId: '6001' },
  ],
  portOptions: [
    { value: '/dev/ttyUSB0', label: '/dev/ttyUSB0 (FTDI)' },
    { value: '/dev/ttyUSB1', label: '/dev/ttyUSB1' },
  ],
  isLoadingPorts: false,
  portError: null,
  refreshPorts: mockRefreshPorts,
};

vi.mock('@/renderer/presentation/hooks/usePortList', () => ({
  usePortList: vi.fn(() => defaultPortListResult),
}));

let api: ReturnType<typeof installMockElectronAPI>;
const mockGetConnectionSettings = vi.fn<() => Promise<ConnectionSettingsDto>>(() => new Promise<never>(() => {}));

// Mock PortSelector and DeviceSelector as simple divs
vi.mock('@/renderer/presentation/components/PortSelector', () => ({
  PortSelector: (props: { selectedPort: string; onPortChange: (v: string) => void; onRefresh: () => void }) => (
    <div data-testid="port-selector">
      <button data-testid="port-select-trigger" onClick={() => props.onPortChange('/dev/ttyUSB0')}>
        Select Port
      </button>
      <button data-testid="port-refresh" onClick={props.onRefresh}>
        Refresh
      </button>
      <span data-testid="selected-port">{props.selectedPort}</span>
    </div>
  ),
}));

vi.mock('@/renderer/presentation/components/DeviceSelector', () => ({
  DeviceSelector: (props: {
    selectedManufacturer: string;
    selectedDeviceId: string;
    deviceOptions: TargetDeviceDto[];
    manufacturerOptions: { value: string; label: string }[];
    onManufacturerChange: (v: string) => void;
    onDeviceChange: (v: string) => void;
  }) => (
    <div data-testid="device-selector">
      <button data-testid="manufacturer-select-trigger" onClick={() => props.onManufacturerChange('DISAG')}>
        Select Manufacturer
      </button>
      <button
        data-testid="device-select-trigger"
        onClick={() => props.onDeviceChange(props.deviceOptions[0]?.id ?? '')}
      >
        Select Device
      </button>
      <span data-testid="selected-manufacturer">{props.selectedManufacturer}</span>
      <span data-testid="selected-device">{props.selectedDeviceId}</span>
      <span data-testid="manufacturer-options">
        {props.manufacturerOptions.map(({ value, label }) => `${value}:${label}`).join(',')}
      </span>
    </div>
  ),
}));

const mockUseConnection = vi.mocked(useConnection);
const mockUsePortList = vi.mocked(usePortList);

let portListState: ReturnType<typeof usePortList> = { ...defaultPortListResult };

// ============================================================
// Tests
// ============================================================

async function renderTab() {
  return act(async () => render(<SettingsConnectionTab />));
}

describe('SettingsConnectionTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseConnection.mockReturnValue({ ...defaultConnectionResult });
    portListState = { ...defaultPortListResult };
    mockUsePortList.mockImplementation(() => portListState);
    api = installMockElectronAPI();
    api.settings.saveConnectionSettings.mockResolvedValue({ success: true });
    api.settings.saveUserPreferences.mockResolvedValue({ success: true });
    api.settings.getUserPreferences.mockResolvedValue({ success: true, data: { laneNumber: 1 } });
    api.settings.getReviewedSoftwareInventory.mockResolvedValue({ success: true, data: null });
    api.settings.getAppSettings.mockImplementation(async () => ({
      success: true,
      data: buildAppSettings({ connection: await mockGetConnectionSettings() }),
    }));
    api.usb.getDevicesByManufacturer.mockImplementation(async ({ manufacturer }) =>
      manufacturer === 'DISAG' ? listed(redDot) : listed(kohto),
    );
    useSessionStore.getState().resetSession();
    usePreferencesStore.getState().applyUserPreferences({ laneNumber: 1 });
  });

  describe('rendering', () => {
    it('displays PortSelector', async () => {
      await renderTab();
      expect(screen.getByTestId('port-selector')).toBeInTheDocument();
    });

    it('displays DeviceSelector', async () => {
      await renderTab();
      expect(screen.getByTestId('device-selector')).toBeInTheDocument();
    });

    it('offers only Kohto and DISAG RedDot connections', async () => {
      await renderTab();

      expect(screen.getByTestId('manufacturer-options').textContent).toBe('KOHTO:Kohto Electronics,DISAG:DISAG RedDot');
    });

    it('displays the Connect button by default (disconnected state)', async () => {
      await renderTab();
      expect(screen.getByText('Connect')).toBeInTheDocument();
    });
  });

  describe('connection', () => {
    it.each(['empty', 'pending', 'failure', 'removed'])(
      'disables connection until an available profile is resolved: %s',
      async (state) => {
        const list = api.usb.getDevicesByManufacturer;
        if (state === 'empty') list.mockResolvedValue(listed());
        if (state === 'pending') list.mockReturnValue(new Promise(() => {}));
        if (state === 'failure') list.mockRejectedValue(new Error('Device query failed'));
        if (state === 'removed') {
          list.mockResolvedValue(listed(pistol, { ...pistol, id: 'BPT216_RS232' }));
          mockGetConnectionSettings.mockResolvedValueOnce({
            portName: '/dev/ttyUSB0',
            manufacturer: 'KOHTO',
            deviceId: 'MT201',
          });
        }
        await renderTab();
        fireEvent.click(screen.getByTestId('port-select-trigger'));
        expect(screen.getByText('Connect')).toBeDisabled();
        fireEvent.click(screen.getByText('Connect'));
        expect(mockConnect).not.toHaveBeenCalled();
      },
    );

    it('does not connect a stale device profile while the manufacturer changes', async () => {
      api.usb.getDevicesByManufacturer.mockResolvedValueOnce(listed(kohto)).mockReturnValue(new Promise(() => {}));
      await renderTab();
      fireEvent.click(screen.getByTestId('port-select-trigger'));
      await act(async () => {
        fireEvent.click(screen.getByTestId('manufacturer-select-trigger'));
      });
      expect(screen.getByText('Connect')).toBeDisabled();
    });

    it('clicking Connect calls connect with the correct arguments', async () => {
      await renderTab();

      // Select a port
      fireEvent.click(screen.getByTestId('port-select-trigger'));

      // Click the Connect button
      fireEvent.click(screen.getByText('Connect'));

      await waitFor(() => {
        expect(mockConnect).toHaveBeenCalledWith('/dev/ttyUSB0', 'KOHTO', 'MT201', 9600);
      });
    });

    it('Connect button is disabled when no port is selected', async () => {
      await renderTab();

      const connectButton = screen.getByText('Connect');
      expect(connectButton).toBeDisabled();
    });

    it('Connect button is disabled when isConnecting=true', async () => {
      mockUseConnection.mockReturnValue({
        ...defaultConnectionResult,
        isConnecting: true,
      });

      await renderTab();

      // Select a port (button remains disabled due to isConnecting)
      fireEvent.click(screen.getByTestId('port-select-trigger'));

      const connectButton = screen.getByText('Connecting...');
      expect(connectButton).toBeDisabled();
    });

    it('Connect button is disabled when multiple devices exist and none is selected', async () => {
      api.usb.getDevicesByManufacturer.mockResolvedValue(listed(kohto, pistol));
      await renderTab();

      // Select a port
      fireEvent.click(screen.getByTestId('port-select-trigger'));

      const connectButton = screen.getByText('Connect');
      expect(connectButton).toBeDisabled();
    });

    it('Connect button is enabled when only one device exists even without device selection', async () => {
      await renderTab();

      // Select a port
      fireEvent.click(screen.getByTestId('port-select-trigger'));

      const connectButton = screen.getByText('Connect');
      expect(connectButton).not.toBeDisabled();
    });

    it('requires reselection when a refresh removes the port, even if the name later returns', async () => {
      const { rerender } = await renderTab();

      fireEvent.click(screen.getByTestId('port-select-trigger'));
      expect(screen.getByText('Connect')).not.toBeDisabled();

      portListState = {
        ...defaultPortListResult,
        ports: [],
        portOptions: [],
      };
      rerender(<SettingsConnectionTab />);
      expect(screen.getByTestId('selected-port')).toBeEmptyDOMElement();
      expect(screen.getByText('Connect')).toBeDisabled();

      portListState = defaultPortListResult;
      rerender(<SettingsConnectionTab />);
      expect(screen.getByText('Connect')).toBeDisabled();
      fireEvent.click(screen.getByTestId('port-select-trigger'));
      expect(screen.getByText('Connect')).not.toBeDisabled();
    });

    it('leaves an unverified saved port unselected', async () => {
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '/dev/ttyUSB9',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
      });

      await renderTab();

      await waitFor(() => {
        expect(screen.getByTestId('selected-port')).toBeEmptyDOMElement();
      });

      expect(screen.getByText('Connect')).toBeDisabled();
    });
  });

  describe('disconnection', () => {
    it('displays the Disconnect button in connected state', async () => {
      mockUseConnection.mockReturnValue({
        ...defaultConnectionResult,
        status: 'connected',
      });

      await renderTab();

      expect(screen.getByText('Disconnect')).toBeInTheDocument();
      expect(screen.queryByText('Connect')).not.toBeInTheDocument();
    });

    it('clicking Disconnect calls disconnect', async () => {
      mockUseConnection.mockReturnValue({
        ...defaultConnectionResult,
        status: 'connected',
      });

      await renderTab();

      fireEvent.click(screen.getByText('Disconnect'));

      await waitFor(() => {
        expect(mockDisconnect).toHaveBeenCalledTimes(1);
      });
    });

    it('Disconnect button is disabled when isDisconnecting=true', async () => {
      mockUseConnection.mockReturnValue({
        ...defaultConnectionResult,
        status: 'connected',
        isDisconnecting: true,
      });

      await renderTab();

      const disconnectButton = screen.getByText('Disconnecting...');
      expect(disconnectButton).toBeDisabled();
    });
  });

  describe('error display', () => {
    it('displays an error message when there is an error', async () => {
      mockUseConnection.mockReturnValue({
        ...defaultConnectionResult,
        error: 'Connection failed',
      });

      await renderTab();

      const errorElement = screen.getByRole('alert');
      expect(errorElement).toBeInTheDocument();
      expect(errorElement).toHaveTextContent('Connection failed');
    });

    it('error display has aria-live="polite"', async () => {
      mockUseConnection.mockReturnValue({
        ...defaultConnectionResult,
        error: 'Connection error',
      });

      await renderTab();

      const errorElement = screen.getByRole('alert');
      expect(errorElement).toHaveAttribute('aria-live', 'polite');
    });

    it('error display is hidden when there is no error', async () => {
      await renderTab();

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('clearError is called when port changes', async () => {
      await renderTab();

      fireEvent.click(screen.getByTestId('port-select-trigger'));

      expect(mockClearError).toHaveBeenCalledTimes(1);
    });

    it('clearError is called when manufacturer changes', async () => {
      await renderTab();

      await act(async () => {
        fireEvent.click(screen.getByTestId('manufacturer-select-trigger'));
      });

      expect(mockClearError).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('selected-manufacturer')).toHaveTextContent('DISAG');
      expect(api.usb.getDevicesByManufacturer).toHaveBeenLastCalledWith({ manufacturer: 'DISAG' });
    });

    it('clearError is called when device changes', async () => {
      await renderTab();

      fireEvent.click(screen.getByTestId('device-select-trigger'));

      expect(mockClearError).toHaveBeenCalledTimes(1);
    });
  });

  describe('settings persistence', () => {
    it('settingsService.saveConnectionSettings is called after successful connection (discipline not included)', async () => {
      await renderTab();

      // Select a port
      fireEvent.click(screen.getByTestId('port-select-trigger'));

      // Click the Connect button
      fireEvent.click(screen.getByText('Connect'));

      await waitFor(() => {
        expect(api.settings.saveConnectionSettings).toHaveBeenCalledWith({
          settings: {
            portName: '/dev/ttyUSB0',
            manufacturer: 'KOHTO',
            deviceId: 'MT201',
            serialNumber: 'ABC123',
            vendorId: '0403',
            productId: '6001',
          },
        });
      });
    });

    it('discipline is saved to userPreferences after successful connection', async () => {
      useSessionStore.setState({ discipline: 'AIR_RIFLE_10M' });

      await renderTab();

      // Select a port
      fireEvent.click(screen.getByTestId('port-select-trigger'));

      // Click the Connect button
      fireEvent.click(screen.getByText('Connect'));

      await waitFor(() => {
        expect(api.settings.saveUserPreferences).toHaveBeenCalledWith({
          preferences: { discipline: 'AIR_RIFLE_10M' },
        });
      });
    });

    it('userPreferences is not saved when discipline is not set', async () => {
      // discipline is null by default after resetSession
      await renderTab();

      fireEvent.click(screen.getByTestId('port-select-trigger'));
      fireEvent.click(screen.getByText('Connect'));

      await waitFor(() => {
        expect(api.settings.saveConnectionSettings).toHaveBeenCalled();
      });

      expect(api.settings.saveUserPreferences).not.toHaveBeenCalled();
    });

    it('keeps the saved connection settings and discipline when the connection fails', async () => {
      mockConnect.mockResolvedValueOnce(false);
      useSessionStore.setState({ discipline: 'AIR_RIFLE_10M' });

      await renderTab();

      fireEvent.click(screen.getByTestId('port-select-trigger'));
      fireEvent.click(screen.getByText('Connect'));

      await waitFor(() => expect(mockConnect).toHaveBeenCalled());
      await Promise.resolve();
      expect(api.settings.saveConnectionSettings).not.toHaveBeenCalled();
      expect(api.settings.saveUserPreferences).not.toHaveBeenCalled();
    });

    it('does not error when settings save fails (non-critical)', async () => {
      api.settings.saveConnectionSettings.mockRejectedValueOnce(new Error('Save failed'));

      await renderTab();

      // Select a port
      fireEvent.click(screen.getByTestId('port-select-trigger'));

      // Click the Connect button - verify no error is thrown
      fireEvent.click(screen.getByText('Connect'));

      await waitFor(() => {
        expect(mockConnect).toHaveBeenCalled();
        expect(api.settings.saveConnectionSettings).toHaveBeenCalled();
      });
    });
  });

  describe('device selection', () => {
    it.each([
      ['CUSTOM', 'CUSTOM'],
      ['SIUS', 'HS10'],
      ['MEYTON', 'MEYTON_DEFAULT'],
      ['DISAG', 'DISAG_DEFAULT'],
    ] as const)('leaves the old %s port unselected and retains saved settings', async (manufacturer, deviceId) => {
      mockGetConnectionSettings.mockResolvedValueOnce({ portName: '/dev/ttyUSB0', manufacturer, deviceId });
      await renderTab();
      expect(await screen.findByRole('alert')).toHaveTextContent(`${manufacturer} / ${deviceId}`);
      expect(screen.getByTestId('selected-port')).toBeEmptyDOMElement();
      fireEvent.click(screen.getByTestId('port-select-trigger'));
      expect(screen.getByText('Connect')).toBeDisabled();
      expect(mockConnect).not.toHaveBeenCalled();
      expect(api.settings.saveConnectionSettings).not.toHaveBeenCalled();
    });

    it('reports an unsupported saved profile even when it has no port', async () => {
      mockGetConnectionSettings.mockResolvedValueOnce({ portName: '', manufacturer: 'SIUS', deviceId: 'UNVERIFIED' });
      await renderTab();
      expect(await screen.findByRole('alert')).toHaveTextContent('SIUS / UNVERIFIED has no supported connection');
      expect(screen.getByText('Connect')).toBeDisabled();
      expect(api.settings.saveConnectionSettings).not.toHaveBeenCalled();
    });

    it('selects the chosen device through the device list', async () => {
      api.usb.getDevicesByManufacturer.mockResolvedValue(listed(kohto, pistol));
      await renderTab();

      fireEvent.click(screen.getByTestId('device-select-trigger'));

      expect(screen.getByTestId('selected-device')).toHaveTextContent('MT201');
    });
  });

  describe('initialization on mount', () => {
    it('requests KOHTO devices on mount', async () => {
      await renderTab();

      await waitFor(() => {
        expect(api.usb.getDevicesByManufacturer).toHaveBeenCalledWith({ manufacturer: 'KOHTO' });
      });
    });

    it('saved settings are restored on mount (port, manufacturer, deviceId)', async () => {
      api.usb.getDevicesByManufacturer.mockResolvedValue(listed(kohto, pistol));
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '/dev/ttyUSB1',
        serialNumber: 'DEF456',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
      });

      await renderTab();

      await waitFor(() => {
        expect(mockGetConnectionSettings).toHaveBeenCalled();
      });

      await waitFor(() => {
        expect(screen.getByTestId('selected-port')).toHaveTextContent('/dev/ttyUSB1');
      });
      expect(screen.getByTestId('selected-manufacturer')).toHaveTextContent('KOHTO');
      await waitFor(() => {
        expect(screen.getByTestId('selected-device')).toHaveTextContent('MT201');
      });
    });

    it('restores the current Kohto model from its saved BP216 alias', async () => {
      api.usb.getDevicesByManufacturer.mockResolvedValue(listed(kohto, pistol));
      mockGetConnectionSettings.mockResolvedValueOnce({
        manufacturer: 'KOHTO',
        deviceId: 'BP216',
        portName: '/dev/ttyUSB1',
        serialNumber: 'DEF456',
      });
      await renderTab();
      await waitFor(() => expect(screen.getByTestId('selected-device')).toHaveTextContent('BPT216'));
      expect(screen.getByTestId('selected-port')).toHaveTextContent('/dev/ttyUSB1');
    });

    it('restores a saved DISAG RedDot selection after loading DISAG devices', async () => {
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '/dev/ttyUSB1',
        manufacturer: 'DISAG',
        deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE',
      });

      await renderTab();

      await waitFor(() => {
        expect(screen.getByTestId('selected-manufacturer')).toHaveTextContent('DISAG');
      });
      await waitFor(() => {
        expect(screen.getByTestId('selected-device')).toHaveTextContent('DISAG_KT_RDT_ZIE_1_RIFLE');
      });
    });

    it('resolves a moved saved device to the current port using serial number', async () => {
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '/dev/ttyUSB9',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
        serialNumber: 'DEF456',
      });

      await renderTab();

      await waitFor(() => {
        expect(mockGetConnectionSettings).toHaveBeenCalled();
      });

      await waitFor(() => {
        expect(screen.getByTestId('selected-port')).toHaveTextContent('/dev/ttyUSB1');
      });
    });

    it('retries saved device resolution after the port list becomes available', async () => {
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '/dev/ttyUSB9',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
        serialNumber: 'DEF456',
      });
      portListState = {
        ...defaultPortListResult,
        ports: [],
        portOptions: [],
      };

      const { rerender } = await renderTab();

      await waitFor(() => {
        expect(mockGetConnectionSettings).toHaveBeenCalled();
      });

      expect(screen.getByTestId('selected-port')).toBeEmptyDOMElement();

      portListState = { ...defaultPortListResult };
      rerender(<SettingsConnectionTab />);

      await waitFor(() => {
        expect(screen.getByTestId('selected-port')).toHaveTextContent('/dev/ttyUSB1');
      });
    });

    it('waits for enumeration before selecting a saved port', async () => {
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '/dev/ttyUSB1',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
      });
      portListState = {
        ...defaultPortListResult,
        ports: [],
        portOptions: [],
        isLoadingPorts: true,
      };

      await renderTab();

      await waitFor(() => {
        expect(mockGetConnectionSettings).toHaveBeenCalled();
      });

      await waitFor(() => {
        expect(screen.getByTestId('selected-port')).toBeEmptyDOMElement();
      });
    });

    it('disables Connect while saved identity is unconfirmed', async () => {
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '/dev/ttyUSB1',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
      });
      portListState = {
        ...defaultPortListResult,
        ports: [],
        portOptions: [],
        isLoadingPorts: true,
      };

      await renderTab();

      await waitFor(() => {
        expect(mockGetConnectionSettings).toHaveBeenCalled();
      });

      await waitFor(() => {
        expect(screen.getByTestId('selected-port')).toBeEmptyDOMElement();
      });

      expect(screen.getByText('Connect')).toBeDisabled();
    });

    it('disables Connect when enumeration fails', async () => {
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '/dev/ttyUSB1',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
      });
      portListState = {
        ...defaultPortListResult,
        ports: [],
        portOptions: [],
        portError: 'Failed to fetch port list' as string | null,
      };

      await renderTab();

      await waitFor(() => {
        expect(mockGetConnectionSettings).toHaveBeenCalled();
      });

      await waitFor(() => {
        expect(screen.getByTestId('selected-port')).toBeEmptyDOMElement();
      });

      expect(screen.getByText('Connect')).toBeDisabled();
    });

    it('keeps the user-selected port when the port list refreshes', async () => {
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '/dev/ttyUSB1',
        serialNumber: 'DEF456',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
      });

      const { rerender } = await renderTab();

      await waitFor(() => {
        expect(screen.getByTestId('selected-port')).toHaveTextContent('/dev/ttyUSB1');
      });

      fireEvent.click(screen.getByTestId('port-select-trigger'));
      expect(screen.getByTestId('selected-port')).toHaveTextContent('/dev/ttyUSB0');

      portListState = {
        ...portListState,
        ports: [
          { path: '/dev/ttyUSB0', manufacturer: 'FTDI', serialNumber: 'ABC123', vendorId: '0403', productId: '6001' },
          { path: '/dev/ttyUSB1', manufacturer: 'FTDI', serialNumber: 'DEF456', vendorId: '0403', productId: '6001' },
          { path: '/dev/ttyUSB2', manufacturer: 'FTDI', serialNumber: 'GHI789', vendorId: '0403', productId: '6001' },
        ],
        portOptions: [
          { value: '/dev/ttyUSB0', label: '/dev/ttyUSB0 (FTDI)' },
          { value: '/dev/ttyUSB1', label: '/dev/ttyUSB1' },
          { value: '/dev/ttyUSB2', label: '/dev/ttyUSB2' },
        ],
      };

      rerender(<SettingsConnectionTab />);

      expect(screen.getByTestId('selected-port')).toHaveTextContent('/dev/ttyUSB0');
    });

    it('laneNumber is not restored from connectionSettings on mount', async () => {
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '/dev/ttyUSB0',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
      });

      await renderTab();

      await waitFor(() => {
        expect(mockGetConnectionSettings).toHaveBeenCalled();
      });

      // laneNumber remains at default value (1) (restored from userPreferences via a separate flow)
      expect(usePreferencesStore.getState().laneNumber).toBe(1);
    });

    it('discipline is not restored from connectionSettings on mount (userPreferences is the single source)', async () => {
      api.usb.getDevicesByManufacturer.mockResolvedValue(listed(kohto, pistol));
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '/dev/ttyUSB0',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
      });

      await renderTab();

      await waitFor(() => {
        expect(mockGetConnectionSettings).toHaveBeenCalled();
      });

      // discipline is not restored from connectionSettings
      expect(screen.getByTestId('selected-device')).toHaveTextContent('MT201');
      expect(useSessionStore.getState().discipline).toBeNull();
    });

    it('does not error when saved settings are empty', async () => {
      api.usb.getDevicesByManufacturer.mockResolvedValue(listed(kohto, pistol));
      mockGetConnectionSettings.mockResolvedValueOnce({
        portName: '',
        manufacturer: 'KOHTO',
      });

      await renderTab();

      await waitFor(() => {
        expect(mockGetConnectionSettings).toHaveBeenCalled();
      });

      // portName is empty so setSelectedPort is not called (remains default)
      expect(screen.getByTestId('selected-port')).toHaveTextContent('');
      // deviceId is undefined so selectDevice is not called
      expect(screen.getByTestId('selected-device')).toBeEmptyDOMElement();
    });

    it('does not error when getConnectionSettings fails', async () => {
      mockGetConnectionSettings.mockRejectedValueOnce(new Error('Storage error'));

      // Verify no error is thrown
      await renderTab();

      await waitFor(() => {
        expect(mockGetConnectionSettings).toHaveBeenCalled();
      });

      // Component renders normally
      expect(screen.getByTestId('port-selector')).toBeInTheDocument();
    });
  });
});
