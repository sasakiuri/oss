import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { FinalResultSheet } from '@/renderer/presentation/features/print/components/FinalResultSheet';

describe('FinalResultSheet', () => {
  it.each([
    [1, '-1.0'],
    [-1, '+1.0'],
  ] as const)('prints signed adjustment %s and flags a placement-affecting intervention', (adjustment, label) => {
    const { container } = render(
      <FinalResultSheet
        championship={{ name: 'Championship', date: 'August 29, 2026', venue: 'Range' }}
        event={{ name: 'Final', eventType: 'BR60S_FINAL' }}
        results={[
          {
            rank: 1,
            firingPointNumber: 1,
            playerName: 'Final Athlete',
            affiliation: 'Team',
            stage1Shots: Array.from({ length: 10 }, () => 10),
            stage1Total: 100,
            stage2Shots: [10, 10],
            stage2Total: 19,
            seriesScores: [50, 50, 19],
            seriesShotCounts: [5, 5, 2],
            totalScore: 119,
            scoreAdjustment: adjustment,
            placementReviewRequired: true,
            remarks: 'Filed correction',
          },
        ]}
      />,
    );

    const firstStage2Cumulative = container.querySelector('.col-stage2-cumulative.cumulative-cell');
    expect(firstStage2Cumulative).toHaveTextContent('119.0');
    expect(
      screen.getByText(
        (_, element) => element?.tagName === 'TD' && Boolean(element.textContent?.includes(`Adjustment ${label}`)),
      ),
    ).toHaveTextContent('Placement review required');
  });

  it('prints a classification code instead of a numeric rank and total', () => {
    render(
      <FinalResultSheet
        championship={{ name: 'Championship', date: 'August 29, 2026', venue: 'Range' }}
        event={{ name: 'Final', eventType: 'BR60S_FINAL' }}
        results={[
          {
            rank: 0,
            firingPointNumber: 2,
            playerName: 'Classified Athlete',
            affiliation: 'Team',
            stage1Shots: Array.from({ length: 10 }, () => 10),
            stage1Total: 100,
            stage2Shots: [],
            stage2Total: 0,
            totalScore: 0,
            classificationCode: 'AD_DSQ',
            remarks: 'Equipment control failure',
          },
        ]}
      />,
    );

    expect(screen.getByText('AD-DSQ')).toBeInTheDocument();
    expect(screen.getAllByText('—')).not.toHaveLength(0);
  });
});

it('aligns every Final column with shot pairs, adjusted series and elimination', () => {
  const { container } = render(
    <FinalResultSheet
      championship={{ name: 'Cup', date: 'August 29, 2026', venue: 'Range' }}
      event={{ name: 'Final', eventType: 'BR60S_FINAL' }}
      results={[
        {
          rank: 7,
          firingPointNumber: 1,
          playerName: 'Athlete',
          affiliation: 'Club',
          stage1Shots: Array.from({ length: 10 }, () => 10),
          stage1Total: 100,
          stage2Shots: [9, 8, 7, 6],
          stage2Total: 29,
          totalScore: 129,
          seriesScores: [50, 50, 16],
          eliminatedAtShot: 14,
          remarks: '',
        },
      ]}
    />,
  );
  const texts = (selector: string) => Array.from(container.querySelectorAll(selector), (cell) => cell.textContent);
  expect(texts('thead .header-row-2 th')).toEqual(['5', '10', '12', '14', '16', '18', '20', '22', '24']);
  expect(texts('tbody .cumulative-cell')).toEqual(['50.0', '100.0', '116.0', '129.0', '—', '—', '—', '—', '—']);
  expect(texts('tbody .col-stage2-shot').slice(0, 14)).toEqual([
    '9.0',
    '7.0',
    '—',
    '—',
    '—',
    '—',
    '—',
    '8.0',
    '6.0',
    '—',
    '—',
    '—',
    '—',
    '—',
  ]);
  expect(texts('tbody .col-stage2-cumulative.after-elimination')).toHaveLength(5);
  expect(texts('tbody .col-remarks')).toEqual(['E14']);
});

it.each(['AR60_FINAL', 'AP60_FINAL', 'BR60S_FINAL', 'BP60_FINAL'])(
  'counts both adjusted singles in every printed pair for %s',
  (eventType) => {
    const { container } = render(
      <FinalResultSheet
        championship={{ name: 'Cup', date: 'August 29, 2026', venue: 'Range' }}
        event={{ name: 'Final', eventType }}
        results={[
          {
            rank: 1,
            firingPointNumber: 1,
            playerName: 'Athlete',
            affiliation: 'Club',
            remarks: '',
            stage1Shots: Array.from({ length: 10 }, () => 10),
            stage1Total: 100,
            stage2Shots: Array.from({ length: 14 }, () => 10),
            stage2Total: 139,
            totalScore: 239,
            seriesShotCounts: [5, 5, ...Array.from({ length: 14 }, () => 1)],
            seriesScores: [50, 50, 10, 9, ...Array.from({ length: 12 }, () => 10)],
          },
        ]}
      />,
    );
    expect(Array.from(container.querySelectorAll('tbody .cumulative-cell'), (cell) => cell.textContent)).toEqual([
      '50.0',
      '100.0',
      '119.0',
      '139.0',
      '159.0',
      '179.0',
      '199.0',
      '219.0',
      '239.0',
    ]);
  },
);
