// SPDX-License-Identifier: Apache-2.0
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SideMenu, type SideMenuProps } from '@/renderer/presentation/components/SideMenu';
import { useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { useDirectorMembershipStore } from '@/renderer/presentation/stores/directorMembershipStore';

vi.mock('@/renderer/presentation/components/RangeOfficerMenu', () => ({
  RangeOfficerMenu: () => <button aria-label="Range Officer" />,
}));

// ---------- helpers ----------

function defaultProps(overrides: Partial<SideMenuProps> = {}): SideMenuProps {
  return {
    onZoomClick: vi.fn(),
    onPreparationClick: vi.fn(),
    onMatchClick: vi.fn(),
    onNextStageClick: vi.fn(),
    onSettingsClick: vi.fn(),
    ...overrides,
  };
}

// ---------- tests ----------

beforeEach(() => {
  useCompetitionStore.getState().resetCompetition();
  useCompetitionStore.setState({ targetControl: { status: 'loaded', value: null } });
});

describe('SideMenu', () => {
  beforeEach(() => {
    useDirectorMembershipStore.setState({ membership: { competitionId: null, revision: 0 }, hydrated: true });
  });

  describe('basic rendering', () => {
    it('renders competition controls, official requests, printing and settings', () => {
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Zoom' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Preparation' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Match' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Next Stage' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Range Officer' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Print' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
    });

    it('has a navigation role', () => {
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('navigation', { name: 'Side Menu' })).toBeInTheDocument();
    });

    it('applies className', () => {
      const { container } = render(<SideMenu {...defaultProps({ className: 'extra' })} />);

      expect(container.firstChild).toHaveClass('extra');
    });
  });

  describe('button clicks', () => {
    it('calls onZoomClick when Zoom button is clicked', async () => {
      const user = userEvent.setup();
      const onZoomClick = vi.fn();
      render(<SideMenu {...defaultProps({ onZoomClick })} />);

      await user.click(screen.getByRole('button', { name: 'Zoom' }));

      expect(onZoomClick).toHaveBeenCalledTimes(1);
    });

    it('calls onPreparationClick when Preparation button is clicked', async () => {
      const user = userEvent.setup();
      const onPreparationClick = vi.fn();
      render(<SideMenu {...defaultProps({ onPreparationClick })} />);

      await user.click(screen.getByRole('button', { name: 'Preparation' }));

      expect(onPreparationClick).toHaveBeenCalledTimes(1);
    });

    it('calls onMatchClick when Match button is clicked (during SERIES_COMPLETE)', async () => {
      useCompetitionStore.setState({ competitionId: 'comp-1', phase: 'SERIES_COMPLETE' });
      const user = userEvent.setup();
      const onMatchClick = vi.fn();
      render(<SideMenu {...defaultProps({ onMatchClick })} />);

      await user.click(screen.getByRole('button', { name: 'Match' }));

      expect(onMatchClick).toHaveBeenCalledTimes(1);
    });

    it('calls onSettingsClick when Settings button is clicked', async () => {
      const user = userEvent.setup();
      const onSettingsClick = vi.fn();
      render(<SideMenu {...defaultProps({ onSettingsClick })} />);

      await user.click(screen.getByRole('button', { name: 'Settings' }));

      expect(onSettingsClick).toHaveBeenCalledTimes(1);
    });

    it('calls onPrintClick when Print button is clicked', async () => {
      const user = userEvent.setup();
      const onPrintClick = vi.fn();
      render(<SideMenu {...defaultProps({ onPrintClick })} />);

      await user.click(screen.getByRole('button', { name: 'Print' }));

      expect(onPrintClick).toHaveBeenCalledTimes(1);
    });

    it('calls onNextStageClick when Next Stage button is clicked (during ACTIVE+!scored)', async () => {
      useCompetitionStore.setState({ competitionId: 'comp-1', phase: 'ACTIVE', scored: false });
      const user = userEvent.setup();
      const onNextStageClick = vi.fn();
      render(<SideMenu {...defaultProps({ onNextStageClick })} />);

      await user.click(screen.getByRole('button', { name: 'End Preparation' }));

      expect(onNextStageClick).toHaveBeenCalledTimes(1);
    });
  });

  describe('legacy mode (no competitionId)', () => {
    beforeEach(() => {
      useDirectorMembershipStore.setState({ membership: { competitionId: null, revision: 0 }, hydrated: true });
      useCompetitionStore.setState({ competitionId: null });
    });

    it('Preparation and Match are always enabled', () => {
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Preparation' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Match' })).toBeEnabled();
    });

    it('Next Stage is always disabled', () => {
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Next Stage' })).toBeDisabled();
    });

    it('Preparation/Match do not become active', () => {
      useCompetitionStore.setState({ phase: 'ACTIVE', scored: false });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Preparation' })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: 'Match' })).toHaveAttribute('aria-pressed', 'false');
    });
  });

  describe('competition mode disable logic', () => {
    beforeEach(() => {
      useDirectorMembershipStore.setState({ membership: { competitionId: null, revision: 0 }, hydrated: true });
      useCompetitionStore.setState({ competitionId: 'comp-1' });
    });

    it('IDLE: Preparation enabled, Match disabled, NextStage disabled', () => {
      useCompetitionStore.setState({ phase: 'IDLE' });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Preparation' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Match' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Next Stage' })).toBeDisabled();
    });

    it('ACTIVE+!scored: Preparation enabled, Match enabled, NextStage enabled', () => {
      useCompetitionStore.setState({ phase: 'ACTIVE', scored: false });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Preparation' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Match' })).toBeEnabled();
      // Next Stage tooltip changes to End Preparation
      expect(screen.getByRole('button', { name: 'End Preparation' })).toBeEnabled();
    });

    it('ACTIVE+scored: Preparation enabled, Match disabled, NextStage disabled', () => {
      useCompetitionStore.setState({ phase: 'ACTIVE', scored: true });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Preparation' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Match' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Next Stage' })).toBeDisabled();
    });

    it('SERIES_COMPLETE: all buttons enabled', () => {
      useCompetitionStore.setState({ phase: 'SERIES_COMPLETE' });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Preparation' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Match' })).toBeEnabled();
      // Next Stage tooltip changes to Advance
      expect(screen.getByRole('button', { name: 'Advance' })).toBeEnabled();
    });

    it('SERIES_ENTERED: Preparation enabled, Match enabled, NextStage disabled', () => {
      useCompetitionStore.setState({ phase: 'SERIES_ENTERED' });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Preparation' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Match' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Next Stage' })).toBeDisabled();
    });

    it('STAGE_ENTERED: Preparation enabled, Match enabled, NextStage disabled', () => {
      useCompetitionStore.setState({ phase: 'STAGE_ENTERED' });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Preparation' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Match' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Next Stage' })).toBeDisabled();
    });

    it('FINISHED: all buttons disabled', () => {
      useCompetitionStore.setState({ phase: 'FINISHED' });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Preparation' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Match' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Next Stage' })).toBeDisabled();
    });

    it('Zoom/Settings are enabled even during FINISHED', () => {
      useCompetitionStore.setState({ phase: 'FINISHED' });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Zoom' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Settings' })).toBeEnabled();
    });
  });

  describe('active state display', () => {
    beforeEach(() => {
      useDirectorMembershipStore.setState({ membership: { competitionId: null, revision: 0 }, hydrated: true });
      useCompetitionStore.setState({ competitionId: 'comp-1' });
    });

    it('Preparation has aria-pressed=true during ACTIVE+!scored', () => {
      useCompetitionStore.setState({ phase: 'ACTIVE', scored: false });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Preparation' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: 'Match' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('Match has aria-pressed=true during ACTIVE+scored', () => {
      useCompetitionStore.setState({ phase: 'ACTIVE', scored: true });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Match' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: 'Preparation' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('neither is active during IDLE', () => {
      useCompetitionStore.setState({ phase: 'IDLE' });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Preparation' })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: 'Match' })).toHaveAttribute('aria-pressed', 'false');
    });
  });

  describe('Next Stage tooltip', () => {
    beforeEach(() => {
      useDirectorMembershipStore.setState({ membership: { competitionId: null, revision: 0 }, hydrated: true });
      useCompetitionStore.setState({ competitionId: 'comp-1' });
    });

    it('shows "End Preparation" during ACTIVE+!scored', () => {
      useCompetitionStore.setState({ phase: 'ACTIVE', scored: false });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'End Preparation' })).toBeInTheDocument();
    });

    it('shows "Advance" during SERIES_COMPLETE', () => {
      useCompetitionStore.setState({ phase: 'SERIES_COMPLETE' });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Advance' })).toBeInTheDocument();
    });

    it('shows "Next Stage" during other phases', () => {
      useCompetitionStore.setState({ phase: 'IDLE' });
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Next Stage' })).toBeInTheDocument();
    });
  });

  describe('Print button disable', () => {
    it('Print button is disabled when onPrintClick is not specified', () => {
      render(<SideMenu {...defaultProps()} />);

      expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    });

    it('Print button is enabled when onPrintClick is specified', () => {
      render(<SideMenu {...defaultProps({ onPrintClick: vi.fn() })} />);

      expect(screen.getByRole('button', { name: 'Print' })).toBeEnabled();
    });
  });
});

describe('Director membership menu controls', () => {
  it.each(['unknown', 'joined', 'failed'])(
    'disables progress with an accessible reason while %s, preserving other controls',
    async (status) => {
      useCompetitionStore.setState({ competitionId: 'comp-1', phase: 'SERIES_COMPLETE', scored: false });
      useDirectorMembershipStore.setState({
        membership: status === 'joined' ? { competitionId: 'remote-1', revision: 1 } : null,
        hydrated: status === 'joined',
        hydrationFailed: status === 'failed',
      });
      const props = defaultProps({ onPrintClick: vi.fn() });
      const { rerender } = render(<SideMenu {...props} />);
      const reason =
        status === 'joined'
          ? 'Competition progress is controlled by Director'
          : status === 'failed'
            ? 'Director membership could not be loaded'
            : 'Director membership is not yet available';
      for (const label of ['Preparation', 'Match', 'Advance']) {
        const button = screen.getByRole('button', { name: label });
        expect(button).toBeDisabled();
        expect(button).toHaveAccessibleDescription(reason);
        expect(button).toHaveAttribute('title', `${label}: ${reason}`);
      }
      const user = userEvent.setup();
      for (const label of ['Zoom', 'Settings', 'Print', 'Range Officer'])
        expect(screen.getByRole('button', { name: label })).toBeEnabled();
      await user.click(screen.getByRole('button', { name: 'Zoom' }));
      await user.click(screen.getByRole('button', { name: 'Settings' }));
      await user.click(screen.getByRole('button', { name: 'Print' }));
      expect(props.onZoomClick).toHaveBeenCalledOnce();
      expect(props.onSettingsClick).toHaveBeenCalledOnce();
      expect(props.onPrintClick).toHaveBeenCalledOnce();
      await user.click(screen.getByRole('button', { name: 'Preparation' }));
      expect(props.onPreparationClick).not.toHaveBeenCalled();
      act(() => {
        useDirectorMembershipStore.getState().completeHydration({ competitionId: null, revision: 2 });
      });
      rerender(<SideMenu {...props} />);
      expect(screen.getByRole('button', { name: 'Preparation' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Match' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Advance' })).toBeEnabled();
    },
  );
});
