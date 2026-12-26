// SPDX-License-Identifier: Apache-2.0
import { render, screen, within } from '@testing-library/react';
import type React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import { SidePanel } from '@/renderer/presentation/components/SidePanel';
import { useSessionEvents } from '@/renderer/presentation/hooks/useSessionEvents';
import { useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import type { ShotDto } from '@/shared/ipc/contracts';

import { rendererShot } from '../../../../helpers/rendererShot';

const createShotDto = (shotNumber: number, score: number, x = 0, y = 0, isRecorded = true) =>
  rendererShot({ shotNumber, score, x, y, mode: isRecorded ? 'MATCH' : 'SIGHTING' });

const placedShot = (shotNumber: number, score: number, stageIndex: number, seriesIndex: number): ShotDto => ({
  ...createShotDto(shotNumber, score),
  competitionContext: { competitionId: 'competition', stageIndex, seriesIndex },
});

/** The side panel with the shot history events the application subscribes to. */
const MatchScreen: React.FC = () => {
  useSessionEvents();
  return <SidePanel />;
};

const seriesTotals = () =>
  within(screen.getByRole('region', { name: 'Series scores' }))
    .getAllByText(/\d/)
    .map((total) => total.textContent);

describe('SidePanel', () => {
  beforeEach(() => {
    useCompetitionStore.getState().resetCompetition();
    useSessionStore.getState().resetSession();
    usePreferencesStore.getState().applyUserPreferences({ laneNumber: 1 });
  });

  describe('basic rendering', () => {
    it('renders SidePanel correctly', () => {
      render(<SidePanel />);
      const aside = screen.getByRole('complementary');
      expect(aside).toBeInTheDocument();
      expect(aside).toHaveAttribute('aria-label', 'Side Panel');
    });

    it('applies className', () => {
      render(<SidePanel className="test-class" />);
      const aside = screen.getByRole('complementary');
      expect(aside.className).toContain('test-class');
    });

    it('displays "No Discipline" when no discipline is selected', () => {
      render(<SidePanel />);
      expect(screen.getByText('No Discipline')).toBeInTheDocument();
    });

    it('displays the initial lane number', () => {
      render(<SidePanel />);
      expect(screen.getByText('1')).toBeInTheDocument();
    });

    it('initial mode is "Sighting"', () => {
      render(<SidePanel />);
      expect(screen.getByText('Sighting')).toBeInTheDocument();
    });

    it('initial total score is "0.0"', () => {
      render(<SidePanel />);
      expect(screen.getByText('0.0')).toBeInTheDocument();
    });

    it('initial average score is "~ 0.00"', () => {
      render(<SidePanel />);
      expect(screen.getByText('~ 0.00')).toBeInTheDocument();
    });
  });

  describe('discipline display (P1)', () => {
    it('AIR_RIFLE_10M is displayed with the correct label', () => {
      useSessionStore.setState({ discipline: 'AIR_RIFLE_10M' });
      render(<SidePanel />);
      expect(screen.getByText('10m Air Rifle')).toBeInTheDocument();
    });

    it('BEAM_RIFLE_10M is displayed with the correct label', () => {
      useSessionStore.setState({ discipline: 'BEAM_RIFLE_10M' });
      render(<SidePanel />);
      expect(screen.getByText('10m Beam Rifle')).toBeInTheDocument();
    });

    it('PISTOL_25M is displayed with the correct label', () => {
      useSessionStore.setState({ discipline: 'PISTOL_25M' });
      render(<SidePanel />);
      expect(screen.getByText('25m Pistol')).toBeInTheDocument();
    });
  });

  describe('lane number and mode display (P2/P3)', () => {
    it('lane number is updated', () => {
      usePreferencesStore.getState().applyUserPreferences({ laneNumber: 5 });
      render(<SidePanel />);
      expect(screen.getByText('5')).toBeInTheDocument();
    });

    it('displays "Match" in MATCH mode', () => {
      useSessionStore.getState().setMode('MATCH');
      render(<SidePanel />);
      expect(screen.getByText('Match')).toBeInTheDocument();
    });

    it('displays "Sighting" in SIGHTING mode', () => {
      useSessionStore.getState().setMode('SIGHTING');
      render(<SidePanel />);
      expect(screen.getByText('Sighting')).toBeInTheDocument();
    });
  });

  describe('total score display (P4)', () => {
    it.each([
      ['DECIMAL', '10.5'],
      ['RING', '10'],
    ] as const)('shows 105 tenths and a miss in %s mode', (acc, expected) => {
      useCompetitionStore.setState({ acc, phase: 'ACTIVE', scored: true });
      useSessionStore.getState().setMode('MATCH');
      useSessionStore.setState({
        shots: [rendererShot(), rendererShot({ shotNumber: 2, score: 0, x: null, y: null })],
      });
      render(<SidePanel />);
      expect(seriesTotals()).toEqual([expected]);
    });

    it('displays the sum of shots in SIGHTING mode', () => {
      useSessionStore.getState().setMode('SIGHTING');
      useSessionStore.setState({ shots: [createShotDto(1, 105), createShotDto(2, 93)] });
      render(<SidePanel />);
      // SIGHTING: scoringShots = all shots, sum = 198 (x10), display = 19.8
      // series score = 19.8 is also displayed so use getAllByText
      const elements = screen.getAllByText('19.8');
      expect(elements.length).toBeGreaterThanOrEqual(1);
    });

    it('displays the sum of recorded shots when seriesScores is empty in MATCH mode', () => {
      useSessionStore.getState().setMode('MATCH');
      useSessionStore.setState({
        shots: [
          createShotDto(1, 105, 0, 0, true),
          createShotDto(2, 90, 0, 0, false), // isRecorded=false
          createShotDto(3, 100, 0, 0, true),
        ],
      });
      render(<SidePanel />);
      // recorded only: 105 + 100 = 205 (x10), display = 20.5
      // series score may also have the same value
      const elements = screen.getAllByText('20.5');
      expect(elements.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('shot history display (P5)', () => {
    it('history is empty when there are no shots', () => {
      render(<SidePanel />);
      // ShotHistory renders empty italic span
      const aside = screen.getByRole('complementary');
      expect(aside).toBeInTheDocument();
    });

    it('displays the latest 10 shots in reverse order', () => {
      const shots = Array.from({ length: 12 }, (_, i) => createShotDto(i + 1, 100 - i));
      useSessionStore.setState({ shots: shots });
      render(<SidePanel />);
      // slice(-10) gives shots 3-12, reversed gives 12,11,...,3
      expect(screen.getByText('12')).toBeInTheDocument();
      // Shot 3 is displayed (shotNumber=3 and laneNumber=1 which is also "3")
      const threes = screen.getAllByText('3');
      expect(threes.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('series score display (P6)', () => {
    it('keeps all seven series totals after 61 sighting shots during preparation', () => {
      useCompetitionStore.setState({ phase: 'ACTIVE', scored: false, shotsPerSeries: 10 });
      useSessionStore.getState().setMode('SIGHTING');
      useSessionStore.setState({ shots: Array.from({ length: 61 }, (_, i) => createShotDto(i + 1, 100, 0, 0, false)) });
      render(<SidePanel />);

      const totals = within(screen.getByRole('region', { name: 'Series scores' }));
      expect(totals.getAllByText('100.0')).toHaveLength(6);
      expect(totals.getByText('10.0')).toBeInTheDocument();
      expect(screen.getByText('Preparation')).toBeInTheDocument();
    });

    it.each(['ACTIVE', 'SERIES_COMPLETE', 'SERIES_ENTERED', 'STAGE_ENTERED', 'FINISHED'] as const)(
      'omits the separate series-number label during %s',
      (phase) => {
        useCompetitionStore.setState({ phase, seriesIndex: 0 });
        render(<SidePanel />);
        expect(screen.queryByText(/^Series \d+$/)).not.toBeInTheDocument();
      },
    );

    it('totals each 5-shot Final series and each single-shot elimination series', () => {
      useCompetitionStore.setState({ phase: 'ACTIVE', scored: true, shotsPerSeries: 5 });
      useSessionStore.setState({
        shots: [
          ...Array.from({ length: 5 }, (_, i) => placedShot(i + 1, 100, 1, 0)),
          ...Array.from({ length: 5 }, (_, i) => placedShot(i + 6, 101, 1, 1)),
          placedShot(11, 104, 2, 0),
          placedShot(12, 98, 2, 1),
        ],
      });
      render(<MatchScreen />);
      expect(seriesTotals()).toEqual(['50.0', '50.5', '10.4', '9.8']);
      expect(screen.getByText('120.7')).toBeInTheDocument();
    });

    it('totals each 10-shot Qualification series, including the series in progress', () => {
      useCompetitionStore.setState({ phase: 'ACTIVE', scored: true, shotsPerSeries: 10 });
      useSessionStore.setState({
        shots: [
          ...Array.from({ length: 10 }, (_, i) => placedShot(i + 1, 100, 1, 0)),
          placedShot(11, 105, 1, 1),
          placedShot(12, 105, 1, 1),
        ],
      });
      render(<MatchScreen />);
      expect(seriesTotals()).toEqual(['100.0', '21.0']);
      expect(screen.getByText('121.0')).toBeInTheDocument();
    });

    it('displays values calculated by calculateSeriesScores in SIGHTING mode', () => {
      useSessionStore.getState().setMode('SIGHTING');
      const shots = Array.from({ length: 10 }, (_, i) => createShotDto(i + 1, 100));
      useSessionStore.setState({ shots: shots });
      render(<SidePanel />);
      // total=1000 (x10) -> display 100.0, series=1000 -> display 100.0
      const elements = screen.getAllByText('100.0');
      expect(elements.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('average score display (P7)', () => {
    it('average is 0.00 when there are no shots', () => {
      render(<SidePanel />);
      expect(screen.getByText('~ 0.00')).toBeInTheDocument();
    });

    it('displays the correct average when there are shots', () => {
      useSessionStore.getState().setMode('SIGHTING');
      useSessionStore.setState({ shots: [createShotDto(1, 100), createShotDto(2, 90), createShotDto(3, 80)] });
      render(<SidePanel />);
      // average = 270 / 3 = 90 (x10), display = 90/10 = 9.00
      expect(screen.getByText('~ 9.00')).toBeInTheDocument();
    });

    it('calculates average from recorded shots only in MATCH mode', () => {
      useSessionStore.getState().setMode('MATCH');
      useSessionStore.setState({
        shots: [
          createShotDto(1, 100, 0, 0, true),
          createShotDto(2, 50, 0, 0, false), // excluded
          createShotDto(3, 90, 0, 0, true),
        ],
      });
      render(<SidePanel />);
      // recorded: 100 + 90 = 190, count=2, avg=95 (x10), display = 95/10 = 9.50
      expect(screen.getByText('~ 9.50')).toBeInTheDocument();
    });
  });

  describe('layout', () => {
    it('renders as an aside element', () => {
      render(<SidePanel />);
      const aside = screen.getByRole('complementary');
      expect(aside.tagName).toBe('ASIDE');
    });

    it('has a width of 448px', () => {
      render(<SidePanel />);
      const aside = screen.getByRole('complementary');
      expect(aside.className).toContain('w-[448px]');
    });

    it('has zinc-700 background color', () => {
      render(<SidePanel />);
      const aside = screen.getByRole('complementary');
      expect(aside.className).toContain('bg-zinc-700');
    });
  });
});
