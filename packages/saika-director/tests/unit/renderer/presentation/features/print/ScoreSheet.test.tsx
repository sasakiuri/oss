import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ScoreSheet } from '@/renderer/presentation/features/print/components/ScoreSheet';

const entry = { laneId: 'lane-1', channel: 1, relay: 1, playerName: 'Athlete' };

describe('ScoreSheet', () => {
  it('prints sorted details and integer subtotals without mutating the received shot order', () => {
    const shots = Array.from({ length: 11 }, (_, index) => ({
      seriesNumber: 1,
      shotNumber: 11 - index,
      value: index + 0.1,
      integerValue: index,
      disposition: 'SCORED' as const,
    }));
    const { container } = render(
      <ScoreSheet
        data={{
          ...entry,
          affiliation: '',
          allShots: shots,
          seriesScores: [56.1, 0],
          totalScore: 56.1,
          totalIntegerScore: 55,
        }}
      />,
    );

    expect(container.querySelector('.series-score')).toHaveTextContent('56.1(55)');
    expect(container.querySelector('.series-header')).toHaveTextContent('Serie 1: 55(56.1)');
    const values = Array.from(
      container.querySelectorAll('.series-block:first-child .shot-value'),
      (cell) => cell.textContent,
    );
    expect(values.slice(0, 10)).toEqual(['10.1', '9.1', '8.1', '7.1', '6.1', '5.1', '4.1', '3.1', '2.1', '1.1']);
    expect(values.slice(10)).toEqual(['0.1', '-', '-', '-', '-']);
    expect(shots[0]?.shotNumber).toBe(11);
    expect(container.querySelectorAll('.series-block')).toHaveLength(2);
  });

  it('keeps the reported summary separate from later shots and counts repeated values across series', () => {
    const { container } = render(
      <ScoreSheet
        data={{
          ...entry,
          affiliation: '',
          allShots: [
            { seriesNumber: 3, shotNumber: 21, value: 10.4, integerValue: 10, disposition: 'SCORED' },
            { seriesNumber: 1, shotNumber: 1, value: 10.2, integerValue: 10, disposition: 'SCORED' },
            { seriesNumber: 3, shotNumber: 22, value: 0, integerValue: 0, disposition: 'MISS' },
          ],
          seriesScores: [10.2],
          totalScore: 10.2,
          totalIntegerScore: 10,
        }}
      />,
    );

    expect(container.querySelectorAll('.series-score')).toHaveLength(1);
    expect(container.querySelectorAll('.series-block')).toHaveLength(3);
    expect(screen.getByText('Serie 2: -')).toBeInTheDocument();
    expect(screen.getByText('Serie 3: -')).toBeInTheDocument();
    expect(screen.getByText('10.4')).toBeInTheDocument();
    const counts = container.querySelectorAll('.counts-row .zaehler-cell');
    expect(counts[0]).toHaveTextContent('2');
    expect(counts[10]).toHaveTextContent('1');
  });

  it('includes all twelve 25m series and a miss in the final series', () => {
    const { container } = render(
      <ScoreSheet
        data={{
          ...entry,
          affiliation: 'Club',
          seriesScores: Array(12).fill(0),
          totalScore: 0,
          totalIntegerScore: 0,
          allShots: [{ shotNumber: 60, value: 0, integerValue: 0, seriesNumber: 12, disposition: 'MISS' }],
        }}
      />,
    );
    expect(container.querySelectorAll('.series-block')).toHaveLength(12);
    expect(screen.getByText('M')).toBeInTheDocument();
    expect(screen.getByText(/Serie 12:/)).toBeInTheDocument();
  });

  it('prints an assigned no-shot miss as M', () => {
    render(
      <ScoreSheet
        data={{
          ...entry,
          affiliation: 'Club',
          allShots: [
            {
              shotNumber: 1,
              value: 0,
              integerValue: 0,
              seriesNumber: 1,
              disposition: 'MISS',
            },
          ],
          seriesScores: [0, 0, 0, 0, 0, 0],
          totalScore: 0,
          totalIntegerScore: 0,
        }}
      />,
    );

    expect(screen.getByText('M')).toBeInTheDocument();
  });
});
