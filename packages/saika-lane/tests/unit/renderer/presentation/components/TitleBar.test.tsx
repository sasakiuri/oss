// SPDX-License-Identifier: Apache-2.0
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TitleBar, type TitleBarProps } from '@/renderer/presentation/components/TitleBar';

// Mock useEscapeKey
vi.mock('@/renderer/presentation/hooks/useEscapeKey', () => ({
  useEscapeKey: vi.fn(),
}));

// ---------- helpers ----------

function defaultProps(overrides: Partial<TitleBarProps> = {}): TitleBarProps {
  return {
    isMaximized: false,
    isFullscreen: false,
    onMinimize: vi.fn(),
    onMaximize: vi.fn(),
    onClose: vi.fn(),
    onToggleFullscreen: vi.fn(),
    onSettingsOpen: vi.fn(),
    onDebugPanelToggle: vi.fn(),
    onZoomIn: vi.fn(),
    onZoomOut: vi.fn(),
    ...overrides,
  };
}

// ---------- tests ----------

describe('TitleBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('basic rendering', () => {
    it('renders with the banner role', () => {
      render(<TitleBar {...defaultProps()} />);
      expect(screen.getByRole('banner')).toBeInTheDocument();
    });

    it('displays the File, View and Window menus', () => {
      render(<TitleBar {...defaultProps()} />);
      const menubar = screen.getByRole('menubar');
      const menuItems = within(menubar).getAllByRole('menuitem');
      expect(menuItems).toHaveLength(3);
      expect(menuItems[0]).toHaveTextContent('File');
      expect(menuItems[1]).toHaveTextContent('View');
      expect(menuItems[2]).toHaveTextContent('Window');
    });

    it('hides the menu bar in fullscreen mode', () => {
      render(<TitleBar {...defaultProps({ isFullscreen: true })} />);
      expect(screen.queryByRole('menubar')).not.toBeInTheDocument();
    });

    it('displays 3 window control buttons', () => {
      render(<TitleBar {...defaultProps()} />);
      expect(screen.getByLabelText('Minimize')).toBeInTheDocument();
      expect(screen.getByLabelText('Maximize')).toBeInTheDocument();
      expect(screen.getByLabelText('Close')).toBeInTheDocument();
    });

    it('hides custom window control buttons when using native controls overlay', () => {
      render(<TitleBar {...defaultProps({ useNativeControlsOverlay: true })} />);
      expect(screen.queryByLabelText('Minimize')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Maximize')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Close')).not.toBeInTheDocument();
    });

    it('displays the app title', () => {
      render(<TitleBar {...defaultProps()} />);
      expect(screen.getByText('Saika Lane')).toBeInTheDocument();
    });

    it('displays the Restore label when isMaximized=true', () => {
      render(<TitleBar {...defaultProps({ isMaximized: true })} />);
      expect(screen.getByLabelText('Restore')).toBeInTheDocument();
    });
  });

  describe('window controls', () => {
    it('calls onMinimize when the minimize button is clicked', async () => {
      const user = userEvent.setup();
      const props = defaultProps();
      render(<TitleBar {...props} />);

      await user.click(screen.getByLabelText('Minimize'));
      expect(props.onMinimize).toHaveBeenCalledTimes(1);
    });

    it('calls onMaximize when the maximize button is clicked', async () => {
      const user = userEvent.setup();
      const props = defaultProps();
      render(<TitleBar {...props} />);

      await user.click(screen.getByLabelText('Maximize'));
      expect(props.onMaximize).toHaveBeenCalledTimes(1);
    });

    it('calls onClose when the close button is clicked', async () => {
      const user = userEvent.setup();
      const props = defaultProps();
      render(<TitleBar {...props} />);

      await user.click(screen.getByLabelText('Close'));
      expect(props.onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('dropdown menu', () => {
    it('opens the dropdown when a menu is clicked', async () => {
      const user = userEvent.setup();
      render(<TitleBar {...defaultProps()} />);

      const menubar = screen.getByRole('menubar');
      const fileButton = within(menubar).getAllByRole('menuitem')[0]!;
      await user.click(fileButton);

      const dropdownMenu = screen.getByRole('menu');
      expect(dropdownMenu).toBeInTheDocument();
      expect(within(dropdownMenu).getByText('Settings...')).toBeInTheDocument();
      expect(within(dropdownMenu).getByText('Quit')).toBeInTheDocument();
    });

    it('closes the dropdown when the same menu is clicked again', async () => {
      const user = userEvent.setup();
      render(<TitleBar {...defaultProps()} />);

      const menubar = screen.getByRole('menubar');
      const fileButton = within(menubar).getAllByRole('menuitem')[0]!;
      await user.click(fileButton);
      expect(screen.getByRole('menu')).toBeInTheDocument();

      await user.click(fileButton);
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('switches to another menu on hover while a menu is open', async () => {
      const user = userEvent.setup();
      render(<TitleBar {...defaultProps()} />);

      const menubar = screen.getByRole('menubar');
      const menuItems = within(menubar).getAllByRole('menuitem');

      // Open the File menu
      await user.click(menuItems[0]!);
      expect(screen.getByText('Settings...')).toBeInTheDocument();

      // Hover over View
      await user.hover(menuItems[1]!);
      expect(screen.getByText('Toggle Fullscreen')).toBeInTheDocument();
      expect(screen.queryByText('Settings...')).not.toBeInTheDocument();
    });

    it('calls onSettingsOpen when Settings is clicked', async () => {
      const user = userEvent.setup();
      const props = defaultProps();
      render(<TitleBar {...props} />);

      // Open the File menu
      const menubar = screen.getByRole('menubar');
      await user.click(within(menubar).getAllByRole('menuitem')[0]!);

      // Click Settings...
      await user.click(screen.getByText('Settings...'));
      expect(props.onSettingsOpen).toHaveBeenCalledTimes(1);
    });

    it('calls onToggleFullscreen when Toggle Fullscreen is clicked', async () => {
      const user = userEvent.setup();
      const props = defaultProps();
      render(<TitleBar {...props} />);

      // Open the View menu
      const menubar = screen.getByRole('menubar');
      await user.click(within(menubar).getByText('View'));

      await user.click(screen.getByText('Toggle Fullscreen'));
      expect(props.onToggleFullscreen).toHaveBeenCalledTimes(1);
    });

    it('closes the dropdown after a menu item is clicked', async () => {
      const user = userEvent.setup();
      render(<TitleBar {...defaultProps()} />);

      // Open the File menu
      const menubar = screen.getByRole('menubar');
      await user.click(within(menubar).getAllByRole('menuitem')[0]!);

      // Click Settings
      await user.click(screen.getByText('Settings...'));
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('displays only the keyboard shortcuts Lane implements', async () => {
      const user = userEvent.setup();
      render(<TitleBar {...defaultProps()} />);

      const menubar = screen.getByRole('menubar');
      await user.click(within(menubar).getAllByRole('menuitem')[0]!);

      expect(within(screen.getByText('Settings...').closest('button')!).getByText('Numpad .')).toBeInTheDocument();
      expect(screen.getByText('Quit').closest('button')).toHaveTextContent(/^Quit$/);
      expect(screen.queryByText('Ctrl+,')).not.toBeInTheDocument();
      expect(screen.queryByText('Ctrl+Q')).not.toBeInTheDocument();
    });

    it('lists only items that perform an action', async () => {
      const user = userEvent.setup();
      const props = defaultProps();
      render(<TitleBar {...props} />);
      const menus = within(screen.getByRole('menubar'))
        .getAllByRole('menuitem')
        .map((menu) => menu.textContent ?? '');

      let clicked = 0;
      for (const menu of menus) {
        await user.click(within(screen.getByRole('menubar')).getByText(menu));
        const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
        for (let index = 0; index < items.length; index++) {
          if (index > 0) await user.click(within(screen.getByRole('menubar')).getByText(menu));
          await user.click(within(screen.getByRole('menu')).getAllByRole('menuitem')[index]!);
          clicked += 1;
        }
      }

      const handlers = [
        props.onSettingsOpen,
        props.onClose,
        props.onToggleFullscreen,
        props.onDebugPanelToggle,
        props.onZoomIn,
        props.onZoomOut,
        props.onMinimize,
        props.onMaximize,
      ];
      expect(clicked).toBe(handlers.length);
      for (const handler of handlers) expect(handler).toHaveBeenCalledOnce();
    });

    it('displays the fullscreen shortcut in the View menu', async () => {
      const user = userEvent.setup();
      render(<TitleBar {...defaultProps()} />);

      const menubar = screen.getByRole('menubar');
      await user.click(within(menubar).getByText('View'));

      expect(screen.getByText('F11')).toBeInTheDocument();
    });
  });
});
