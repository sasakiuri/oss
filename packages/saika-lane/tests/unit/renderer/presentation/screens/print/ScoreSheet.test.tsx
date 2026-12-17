// SPDX-License-Identifier: MIT
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ScoreSheet } from '@/renderer/presentation/screens/print/components/ScoreSheet';
import type { ScoreSheetDto } from '@/shared/ipc/contracts';

function buildScoreSheetDto(overrides?: Partial<ScoreSheetDto>): ScoreSheetDto {
  return {
    sessionId: 'session-001',
    laneNumber: 3,
    relay: 0,
    playerName: 'Test Player',
    affiliation: 'Test Club',
    series: [
      {
        number: 1,
        total: 286,
        integerTotal: 27,
        shots: [
          { shotNumber: 1, value: 105, integerValue: 10, x: null, y: null },
          { shotNumber: 2, value: 98, integerValue: 9, x: null, y: null },
          { shotNumber: 3, value: 83, integerValue: 8, x: null, y: null },
        ],
      },
    ],
    totalScore: 286,
    totalIntegerScore: 27,
    disciplineName: '10m Air Rifle',
    discipline: 'AIR_RIFLE_10M',
    ...overrides,
  };
}

describe('ScoreSheet', () => {
  it('displays the discipline name', () => {
    render(<ScoreSheet data={buildScoreSheetDto()} />);
    expect(screen.getByText('10m Air Rifle')).toBeInTheDocument();
  });

  it('displays the lane number (lane number only when relay=0)', () => {
    render(<ScoreSheet data={buildScoreSheetDto({ laneNumber: 3, relay: 0 })} />);
    expect(screen.getByText('Lane: 3')).toBeInTheDocument();
  });

  it('displays the lane number (relay-laneNumber format when relay>0)', () => {
    render(<ScoreSheet data={buildScoreSheetDto({ laneNumber: 5, relay: 2 })} />);
    expect(screen.getByText('Lane: 2-5')).toBeInTheDocument();
  });

  it('displays the total score', () => {
    const { container } = render(<ScoreSheet data={buildScoreSheetDto({ totalScore: 286, totalIntegerScore: 27 })} />);
    const resultRow = container.querySelector('.result-row');
    expect(resultRow).toBeInTheDocument();
    expect(resultRow!.querySelector('.decimal-main')!.textContent).toBe('28.6');
    expect(resultRow!.querySelector('.integer-sub')!.textContent).toBe('(27)');
  });

  it('displays the player name and affiliation', () => {
    render(<ScoreSheet data={buildScoreSheetDto({ playerName: 'Taro', affiliation: 'Club A' })} />);
    expect(screen.getByText('Taro – Club A')).toBeInTheDocument();
  });

  it('displays only the player name when affiliation is empty', () => {
    render(<ScoreSheet data={buildScoreSheetDto({ playerName: 'Taro', affiliation: '' })} />);
    expect(screen.getByText('Taro')).toBeInTheDocument();
  });

  it('displays shot values formatted', () => {
    render(<ScoreSheet data={buildScoreSheetDto()} />);
    expect(screen.getByText('10.5')).toBeInTheDocument();
    expect(screen.getByText('9.8')).toBeInTheDocument();
    expect(screen.getByText('8.3')).toBeInTheDocument();
  });

  it('displays at least 6 series slots', () => {
    const { container } = render(<ScoreSheet data={buildScoreSheetDto()} />);
    const seriesBlocks = container.querySelectorAll('.series-block');
    expect(seriesBlocks.length).toBeGreaterThanOrEqual(6);
  });

  it('does not crash when there are no shots', () => {
    const dto = buildScoreSheetDto({
      series: [],
      totalScore: 0,
      totalIntegerScore: 0,
    });
    const { container } = render(<ScoreSheet data={dto} />);
    expect(container.querySelector('.score-sheet')).toBeInTheDocument();
  });

  describe('printed page', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** The series main groups for one sheet: their numbers and shot values (tenths) in print order. */
    const PRINTED_SERIES = [
      { number: 1, shots: [105, 98, 83, 100, 101, 99, 97, 96, 95, 109] },
      { number: 2, shots: [100, 0, 54] },
      { number: 4, shots: [107] },
      { number: 5, shots: [0] },
    ];

    function sheetOf(series: typeof PRINTED_SERIES): ScoreSheetDto {
      const printed = series.map(({ number, shots }) => ({
        number,
        total: shots.reduce((sum, value) => sum + value, 0),
        integerTotal: shots.reduce((sum, value) => sum + Math.floor(value / 10), 0),
        shots: shots.map((value, index) => ({
          shotNumber: index + 1,
          value,
          integerValue: Math.floor(value / 10),
          x: index,
          y: -index,
        })),
      }));
      return buildScoreSheetDto({
        series: printed,
        totalScore: printed.reduce((sum, { total }) => sum + total, 0),
        totalIntegerScore: printed.reduce((sum, { integerTotal }) => sum + integerTotal, 0),
      });
    }

    it('prints each series main grouped with its totals and shots in order', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 11, 18, 10, 0, 0));
      const { container } = render(<ScoreSheet data={sheetOf(PRINTED_SERIES)} />);
      expect(container.innerHTML).toMatchSnapshot();
    });
  });
});
