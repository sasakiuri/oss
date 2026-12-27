// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MainScreen } from '@/renderer/presentation/screens/MainScreen';
import { useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { useConnectionNotificationStore } from '@/renderer/presentation/stores/connectionNotificationStore';
import { useConnectionStore } from '@/renderer/presentation/stores/connectionStore';
import { CLEAR_SAFETY_STATE, useSafetyStopStore } from '@/renderer/presentation/stores/safetyStopStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import type { ShotDto } from '@/shared/ipc/contracts';

import { installMockElectronAPI, type MockedElectronAPI } from '../../../../helpers/mockElectronAPI';
import { rendererShot } from '../../../../helpers/rendererShot';

// Mock useTitleBar to prevent async state updates from windowService.getWindowState()
vi.mock('@/renderer/presentation/hooks/useTitleBar', () => ({
  useTitleBar: () => ({
    isMaximized: false,
    isFullscreen: false,
    handleMinimize: vi.fn(),
    handleMaximize: vi.fn(),
    handleClose: vi.fn(),
    handleToggleFullscreen: vi.fn(),
  }),
}));

// Helper to filter out non-DOM-safe props from spread
const NON_DOM_PROPS = new Set([
  'isOpen',
  'onClose',
  'isConnected',
  'onZoomClick',
  'onPreparationClick',
  'onMatchClick',
  'onNextStageClick',
  'onSettingsClick',
  'onDebugPanelToggle',
  'onPrintClick',
  'initialTab',
]);
const filterProps = (props: Record<string, unknown>) => {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (typeof value !== 'function' && typeof value !== 'object' && !NON_DOM_PROPS.has(key)) {
      safe[key] = value;
    }
  }
  return safe;
};

const modeSwitchActions = {
  handlePreparationClick: vi.fn(),
  handleMatchClick: vi.fn(),
  handleNextStageClick: vi.fn(),
  progressError: null,
  dismissProgressError: vi.fn(),
};

let api: MockedElectronAPI;

const setMockWindowChrome = (hasNativeWindowFrame: boolean) => {
  api.hasNativeWindowFrame = hasNativeWindowFrame;
};

// Mock utilities
// SideMenu mock that captures callback props
let capturedSideMenuProps: Record<string, unknown> = {};
vi.mock('@/renderer/presentation/components/SideMenu', () => ({
  SideMenu: (props: Record<string, unknown>) => {
    capturedSideMenuProps = props;
    return <div data-testid="side-menu" {...filterProps(props)} />;
  },
}));
vi.mock('@/renderer/presentation/components/SidePanel', () => ({
  SidePanel: (props: Record<string, unknown>) => <div data-testid="side-panel" {...filterProps(props)} />,
}));
vi.mock('@/renderer/presentation/components/TargetDisplay', () => ({
  TargetDisplay: ({
    shots,
    discipline,
    zoomMode,
  }: {
    shots: { length: number }[];
    discipline: string;
    zoomMode: string;
  }) => (
    <div data-testid="target-display" data-zoom-mode={zoomMode}>
      {shots.length} shots {discipline}
    </div>
  ),
}));
vi.mock('@/renderer/presentation/components/StatusBar', () => ({
  StatusBar: ({ isConnected }: { isConnected: boolean }) => (
    <div data-testid="status-bar">{isConnected ? 'Connected' : 'Disconnected'}</div>
  ),
}));
vi.mock('@/renderer/presentation/components/DebugPane', () => ({
  DebugPane: (props: Record<string, unknown>) => <div data-testid="debug-pane" {...filterProps(props)} />,
}));
vi.mock('@/renderer/presentation/components/SettingsModal', () => ({
  SettingsModal: ({ isOpen, initialTab, onClose }: { isOpen: boolean; initialTab?: string; onClose: () => void }) =>
    isOpen ? (
      <div data-testid="settings-modal-open" data-initial-tab={initialTab ?? 'general'}>
        SettingsModal
        <button onClick={onClose}>Close settings</button>
      </div>
    ) : (
      <div data-testid="settings-modal-closed" />
    ),
}));

describe('MainScreen', () => {
  it('shows unverified remaining time on the paused Lane screen', () => {
    useCompetitionStore.setState({
      interruption: {
        interruptionId: 'restart',
        status: 'PAUSED',
        remainingSeconds: 4000,
        unlimitedSightingShots: false,
        restartHold: false,
        remainingTimeVerified: false,
      },
    });
    render(<MainScreen modeSwitchActions={modeSwitchActions} />);
    expect(screen.getByText('Remaining time not verified — check the time before resuming')).toBeVisible();
    act(() =>
      useCompetitionStore.setState({
        interruption: { ...useCompetitionStore.getState().interruption!, status: 'SIGHTING' },
      }),
    );
    expect(screen.queryByText('Remaining time not verified — check the time before resuming')).not.toBeInTheDocument();
    act(() => useCompetitionStore.setState({ interruption: null }));
  });
  beforeEach(() => {
    // Reset mocks before each test
    vi.clearAllMocks();
    api = installMockElectronAPI();
    useConnectionNotificationStore.getState().dismiss();
    capturedSideMenuProps = {};
    setMockWindowChrome(false);

    useSafetyStopStore.setState(useSafetyStopStore.getInitialState());
    useSessionStore.getState().resetSession();
    useSessionStore.setState({ discipline: 'AIR_RIFLE_10M', mode: 'SIGHTING' });
    useConnectionStore.getState().disconnect();
  });

  describe('basic rendering', () => {
    it('waits for the safety snapshot before requesting firing instructions', () => {
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);
      expect(api.timedTarget.getState).not.toHaveBeenCalled();
    });

    it.each(['STOPPED', 'STOP_REQUEST_UNRECORDED'] as const)(
      'removes firing instructions from the live region while %s',
      async (status) => {
        const now = Date.now();
        api.timedTarget.getState.mockResolvedValueOnce({
          success: true,
          data: {
            sequenceId: '11111111-1111-4111-8111-111111111111',
            competitionId: '22222222-2222-4222-8222-222222222222',
            programId: 'P25_MATCH_RAPID_8',
            programLabel: 'Rapid fire 8 s',
            purpose: 'MATCH',
            stageIndex: 1,
            seriesIndex: 0,
            targetProfileId: 'ISSF_25M_RAPID_FIRE',
            ruleReference: '8.7.6',
            phase: 'FIRING',
            signal: 'GREEN',
            shotWindowOpen: true,
            exposureIndex: 0,
            exposureCount: 1,
            acceptedShotsInExposure: 0,
            loadAt: new Date(now - 67_000).toISOString(),
            attentionAt: new Date(now - 7_000).toISOString(),
            completesAt: new Date(now + 8_000).toISOString(),
            nextLoadAllowedAt: new Date(now + 68_000).toISOString(),
            nextTransitionAt: new Date(now + 8_000).toISOString(),
            terminalReason: null,
          },
        });
        useSafetyStopStore.getState().setState(CLEAR_SAFETY_STATE);
        render(<MainScreen modeSwitchActions={modeSwitchActions} />);
        expect(await screen.findByText('GREEN — FIRE')).toBeVisible();
        act(() => useSafetyStopStore.getState().setState({ ...CLEAR_SAFETY_STATE, status }));
        expect(screen.getByText('STOP')).toBeVisible();
        expect(screen.queryByTestId('timed-target-overlay')).not.toBeInTheDocument();
        await act(async () => useSafetyStopStore.getState().setState(CLEAR_SAFETY_STATE));
        expect(api.timedTarget.getState).toHaveBeenCalledTimes(2);
        expect(screen.queryByText('GREEN — FIRE')).not.toBeInTheDocument();
      },
    );

    it('renders MainScreen correctly', () => {
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      // Main components are displayed
      expect(screen.getByTestId('side-menu')).toBeInTheDocument();
      expect(screen.getByTestId('side-panel')).toBeInTheDocument();
      expect(screen.getByTestId('status-bar')).toBeInTheDocument();
    });

    it('displays SideMenu', () => {
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.getByTestId('side-menu')).toBeInTheDocument();
    });

    it('displays SidePanel', () => {
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.getByTestId('side-panel')).toBeInTheDocument();
    });

    it('displays StatusBar', () => {
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const statusBar = screen.getByTestId('status-bar');
      expect(statusBar).toBeInTheDocument();
      expect(statusBar).toHaveTextContent('Disconnected');
    });

    it('StatusBar displays connected state when connected', () => {
      useConnectionStore.setState({ status: 'connected' });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const statusBar = screen.getByTestId('status-bar');
      expect(statusBar).toHaveTextContent('Connected');
    });

    it('opens connection settings from the disconnect toast action', () => {
      useConnectionNotificationStore.getState().showUnexpectedDisconnect('USB device disconnected unexpectedly');

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      fireEvent.click(screen.getByText('Open Connection Settings'));

      expect(screen.getByTestId('settings-modal-open')).toHaveAttribute('data-initial-tab', 'connection');
    });
  });

  describe('window chrome', () => {
    it('shows custom window controls when the window is frameless', () => {
      setMockWindowChrome(false);

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.getByLabelText('Minimize')).toBeInTheDocument();
      expect(screen.getByLabelText('Maximize')).toBeInTheDocument();
      expect(screen.getByLabelText('Close')).toBeInTheDocument();
    });

    it('hides custom window controls when using the native window frame', () => {
      setMockWindowChrome(true);

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.queryByLabelText('Minimize')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Maximize')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Close')).not.toBeInTheDocument();
    });
  });

  describe('before session start', () => {
    it('does not display TargetDisplay', () => {
      useSessionStore.setState({ currentSessionId: null });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.queryByTestId('target-display')).not.toBeInTheDocument();
    });

    it('displays the no session message', () => {
      useSessionStore.setState({ currentSessionId: null });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.getByText('No session started')).toBeInTheDocument();
      expect(screen.getByText('Please select a discipline from Settings')).toBeInTheDocument();
    });

    it('displays the message when discipline is null', () => {
      useSessionStore.setState({ currentSessionId: 'session-123', discipline: null, mode: 'SIGHTING' });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.getByText('No session started')).toBeInTheDocument();
      expect(screen.queryByTestId('target-display')).not.toBeInTheDocument();
    });
  });

  describe('after session start', () => {
    it('displays TargetDisplay', () => {
      useSessionStore.setState({ currentSessionId: 'session-123', discipline: 'AIR_RIFLE_10M', mode: 'SIGHTING' });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.getByTestId('target-display')).toBeInTheDocument();
    });

    it('does not display the no session message', () => {
      useSessionStore.setState({ currentSessionId: 'session-123', discipline: 'AIR_RIFLE_10M', mode: 'SIGHTING' });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.queryByText('No session started')).not.toBeInTheDocument();
    });

    it('passes shots to TargetDisplay', () => {
      const mockShots: ShotDto[] = [rendererShot({ x: 0.5, y: 0.3, timestamp: new Date().toISOString() })];

      useSessionStore.setState({ currentSessionId: 'session-123', discipline: 'AIR_RIFLE_10M', mode: 'SIGHTING' });
      useSessionStore.setState({ shots: mockShots });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const targetDisplay = screen.getByTestId('target-display');
      expect(targetDisplay).toHaveTextContent('1 shots');
    });

    it('passes discipline to TargetDisplay', () => {
      useSessionStore.setState({ currentSessionId: 'session-123', discipline: 'AIR_RIFLE_10M', mode: 'SIGHTING' });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.getByText(/AIR_RIFLE_10M/)).toBeInTheDocument();
    });
  });

  describe('custom className', () => {
    it('applies a custom className', () => {
      const { container } = render(<MainScreen className="custom-class" modeSwitchActions={modeSwitchActions} />);

      const mainScreen = container.firstChild as HTMLElement;
      expect(mainScreen).toHaveClass('custom-class');
    });

    it('coexists default classes with custom class', () => {
      const { container } = render(<MainScreen className="custom-class" modeSwitchActions={modeSwitchActions} />);

      const mainScreen = container.firstChild as HTMLElement;
      expect(mainScreen).toHaveClass('custom-class');
      expect(mainScreen).toHaveClass('flex');
      expect(mainScreen).toHaveClass('flex-col');
      expect(mainScreen).toHaveClass('h-screen');
    });
  });

  describe('layout', () => {
    it('has a vertical flex layout', () => {
      const { container } = render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const mainScreen = container.firstChild as HTMLElement;
      expect(mainScreen).toHaveClass('flex', 'flex-col', 'h-screen');
    });

    it('has a dark mode background color', () => {
      const { container } = render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const mainScreen = container.firstChild as HTMLElement;
      expect(mainScreen).toHaveClass('bg-zinc-900');
    });

    it('main content area has a horizontal flex layout', () => {
      const { container } = render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const mainContent = container.querySelector('.flex.flex-1.overflow-hidden');
      expect(mainContent).toBeInTheDocument();
    });

    it('has a main tag', () => {
      const { container } = render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const mainElement = container.querySelector('main');
      expect(mainElement).toBeInTheDocument();
    });

    it('main tag has flex-1 class', () => {
      const { container } = render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const mainElement = container.querySelector('main');
      expect(mainElement).toHaveClass('flex-1');
    });
  });

  describe('center content area', () => {
    it('has center-aligned styles', () => {
      const { container } = render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const centerContent = container.querySelector('main');
      expect(centerContent).toHaveClass('flex', 'flex-col', 'items-center', 'justify-center');
    });

    it('is scrollable on overflow', () => {
      const { container } = render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const centerContent = container.querySelector('main');
      expect(centerContent).toHaveClass('overflow-auto');
    });

    it('has a dark mode background color', () => {
      const { container } = render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const centerContent = container.querySelector('main');
      expect(centerContent).toHaveClass('bg-zinc-900');
    });
  });

  describe('complex states', () => {
    it('displays correctly right after session start (no shots)', () => {
      useSessionStore.setState({ currentSessionId: 'session-123', discipline: 'AIR_RIFLE_10M', mode: 'SIGHTING' });
      useSessionStore.setState({ shots: [] });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.getByTestId('target-display')).toBeInTheDocument();
      expect(screen.getByText(/0 shots/)).toBeInTheDocument();
    });

    it('displays correctly with many shots', () => {
      const mockShots: ShotDto[] = Array.from({ length: 60 }, (_, i) =>
        rendererShot({ shotNumber: i + 1, id: `shot-${i + 1}`, score: 100, timestamp: new Date().toISOString() }),
      );

      useSessionStore.setState({ currentSessionId: 'session-123', discipline: 'AIR_RIFLE_10M', mode: 'MATCH' });
      useSessionStore.setState({ shots: mockShots });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.getByText(/60 shots/)).toBeInTheDocument();
    });

    it('displays correctly with mixed sighting and match shots', () => {
      const mockShots: ShotDto[] = [
        rendererShot({ mode: 'SIGHTING', x: 0.5, y: 0.3, timestamp: new Date().toISOString() }),
        rendererShot({
          shotNumber: 2,
          mode: 'SIGHTING',
          score: 98,
          x: 0.2,
          y: 0.1,
          timestamp: new Date().toISOString(),
        }),
        rendererShot({ shotNumber: 3, score: 102, x: 0.1, y: 0.2, timestamp: new Date().toISOString() }),
      ];

      useSessionStore.setState({ currentSessionId: 'session-123', discipline: 'AIR_RIFLE_10M', mode: 'MATCH' });
      useSessionStore.setState({ shots: mockShots });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      // All shots (including sighting) are displayed
      expect(screen.getByText(/3 shots/)).toBeInTheDocument();
    });
  });

  describe('edge cases', () => {
    it('can render with mode switch actions', () => {
      expect(() => {
        render(<MainScreen modeSwitchActions={modeSwitchActions} />);
      }).not.toThrow();
    });

    it('does not error without a session', () => {
      useSessionStore.setState({ currentSessionId: null });

      expect(() => {
        render(<MainScreen modeSwitchActions={modeSwitchActions} />);
      }).not.toThrow();
    });

    it('does not error without shots', () => {
      useSessionStore.setState({ shots: [] });

      expect(() => {
        render(<MainScreen modeSwitchActions={modeSwitchActions} />);
      }).not.toThrow();
    });

    it('works correctly with multiple re-renders', () => {
      const { rerender } = render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      rerender(<MainScreen modeSwitchActions={modeSwitchActions} />);
      rerender(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.getByTestId('side-menu')).toBeInTheDocument();
      expect(screen.getByTestId('side-panel')).toBeInTheDocument();
      expect(screen.getByTestId('status-bar')).toBeInTheDocument();
    });
  });

  describe('accessibility', () => {
    it('uses the main tag appropriately', () => {
      const { container } = render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const mainElement = container.querySelector('main');
      expect(mainElement).toBeInTheDocument();
    });

    it('no session message is readable', () => {
      useSessionStore.setState({ currentSessionId: null });

      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const message = screen.getByText('No session started');
      expect(message).toHaveClass('text-lg');
    });
  });

  describe('keyboard shortcuts', () => {
    it('NumpadDecimal opens SettingsModal', () => {
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      // Initially closed
      expect(screen.getByTestId('settings-modal-closed')).toBeInTheDocument();
      expect(screen.queryByTestId('settings-modal-open')).not.toBeInTheDocument();

      // Press NumpadDecimal
      act(() => {
        fireEvent.keyDown(window, { code: 'NumpadDecimal' });
      });

      // Now open
      expect(screen.getByTestId('settings-modal-open')).toBeInTheDocument();
    });

    it('initialTab is general when opened via NumpadDecimal', () => {
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      act(() => {
        fireEvent.keyDown(window, { code: 'NumpadDecimal' });
      });

      const modal = screen.getByTestId('settings-modal-open');
      expect(modal).toHaveAttribute('data-initial-tab', 'general');
    });

    it('pressing NumpadDecimal again closes the modal', () => {
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      // Open
      act(() => {
        fireEvent.keyDown(window, { code: 'NumpadDecimal' });
      });
      expect(screen.getByTestId('settings-modal-open')).toBeInTheDocument();

      // Close by pressing again
      act(() => {
        fireEvent.keyDown(window, { code: 'NumpadDecimal' });
      });
      expect(screen.getByTestId('settings-modal-closed')).toBeInTheDocument();
      expect(screen.queryByTestId('settings-modal-open')).not.toBeInTheDocument();
    });

    it("closes SettingsModal through the dialog's onClose (Escape, Cancel, backdrop)", () => {
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      // Open modal first with NumpadDecimal
      act(() => {
        fireEvent.keyDown(window, { code: 'NumpadDecimal' });
      });
      expect(screen.getByTestId('settings-modal-open')).toBeInTheDocument();

      fireEvent.click(screen.getByText('Close settings'));

      // Now closed
      expect(screen.getByTestId('settings-modal-closed')).toBeInTheDocument();
      expect(screen.queryByTestId('settings-modal-open')).not.toBeInTheDocument();
    });

    it('does not auto-hide the cursor while SettingsModal is open', () => {
      vi.useFakeTimers();

      try {
        render(<MainScreen modeSwitchActions={modeSwitchActions} />);

        act(() => {
          fireEvent.keyDown(window, { code: 'NumpadDecimal' });
        });

        expect(screen.getByTestId('settings-modal-open')).toBeInTheDocument();

        act(() => {
          vi.advanceTimersByTime(5000);
        });

        expect(document.documentElement).not.toHaveClass('cursor-hidden');
      } finally {
        vi.runOnlyPendingTimers();
        vi.useRealTimers();
        document.documentElement.classList.remove('cursor-hidden');
      }
    });
  });

  describe('progress command failures', () => {
    it('shows the failed command message until it is dismissed', () => {
      const dismissProgressError = vi.fn();
      const { rerender } = render(
        <MainScreen
          modeSwitchActions={{
            ...modeSwitchActions,
            progressError: 'Restore or finish the saved run before starting again.',
            dismissProgressError,
          }}
        />,
      );

      expect(screen.getByRole('alert')).toHaveTextContent('Restore or finish the saved run before starting again.');
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      expect(dismissProgressError).toHaveBeenCalledOnce();

      rerender(<MainScreen modeSwitchActions={modeSwitchActions} />);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  describe('View menu zoom', () => {
    it('steps Zoom In and Zoom Out through the zoom modes in opposite directions', () => {
      useSessionStore.setState({ currentSessionId: 'session-123' });
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);
      const chooseFromViewMenu = (label: string) => {
        fireEvent.click(screen.getByRole('menuitem', { name: 'View' }));
        fireEvent.click(screen.getByRole('menuitem', { name: label }));
      };

      expect(screen.getByTestId('target-display')).toHaveAttribute('data-zoom-mode', 'AUTO');
      chooseFromViewMenu('Zoom In');
      expect(screen.getByTestId('target-display')).toHaveAttribute('data-zoom-mode', 'FULL');
      chooseFromViewMenu('Zoom In');
      expect(screen.getByTestId('target-display')).toHaveAttribute('data-zoom-mode', 'RING_4');
      chooseFromViewMenu('Zoom Out');
      expect(screen.getByTestId('target-display')).toHaveAttribute('data-zoom-mode', 'FULL');
      chooseFromViewMenu('Zoom Out');
      expect(screen.getByTestId('target-display')).toHaveAttribute('data-zoom-mode', 'AUTO');
      chooseFromViewMenu('Zoom Out');
      expect(screen.getByTestId('target-display')).toHaveAttribute('data-zoom-mode', 'RING_8');
    });
  });

  describe('SideMenu callbacks', () => {
    it('passes the shared mode switch actions to SideMenu', () => {
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(capturedSideMenuProps.onPreparationClick).toBe(modeSwitchActions.handlePreparationClick);
      expect(capturedSideMenuProps.onMatchClick).toBe(modeSwitchActions.handleMatchClick);
      expect(capturedSideMenuProps.onNextStageClick).toBe(modeSwitchActions.handleNextStageClick);
    });

    it('onSettingsClick opens Settings with the general tab', () => {
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);

      const onSettingsClick = capturedSideMenuProps.onSettingsClick as () => void;
      act(() => {
        onSettingsClick();
      });

      const modal = screen.getByTestId('settings-modal-open');
      expect(modal).toHaveAttribute('data-initial-tab', 'general');
    });
  });

  describe('state transitions', () => {
    it('correctly transitions from no session to session started', () => {
      // Initial: no session
      const { rerender } = render(<MainScreen modeSwitchActions={modeSwitchActions} />);
      expect(screen.getByText('No session started')).toBeInTheDocument();
      expect(screen.queryByTestId('target-display')).not.toBeInTheDocument();

      // Session started
      act(() => {
        useSessionStore.setState({ currentSessionId: 'session-123', discipline: 'AIR_RIFLE_10M', mode: 'SIGHTING' });
      });
      rerender(<MainScreen modeSwitchActions={modeSwitchActions} />);

      expect(screen.queryByText('No session started')).not.toBeInTheDocument();
      expect(screen.getByTestId('target-display')).toBeInTheDocument();
    });

    it('updates the display when shot count increases', () => {
      useSessionStore.setState({ currentSessionId: 'session-123', discipline: 'AIR_RIFLE_10M', mode: 'SIGHTING' });

      // Initial: no shots
      render(<MainScreen modeSwitchActions={modeSwitchActions} />);
      let targetDisplay = screen.getByTestId('target-display');
      expect(targetDisplay).toHaveTextContent('0 shots');

      // Add shots
      const mockShots: ShotDto[] = [rendererShot({ x: 0.5, y: 0.3, timestamp: new Date().toISOString() })];
      act(() => useSessionStore.setState({ shots: mockShots }));

      targetDisplay = screen.getByTestId('target-display');
      expect(targetDisplay).toHaveTextContent('1 shots');
    });
  });
});
