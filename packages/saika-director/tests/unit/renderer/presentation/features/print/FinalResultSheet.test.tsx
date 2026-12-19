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

it.each([
  { eventType: 'R3P_FINAL', counts: [10, 10, 5, 5, 1, 1, 1, 1, 1], boundary: 30 },
  { eventType: 'RFPM_FINAL', counts: [5, 5, 5, 5, 5, 5, 5, 5], boundary: 15 },
  { eventType: 'P25_FINAL', counts: [5, 5, 5, 5, 5, 5, 5, 5, 5, 5], boundary: 20 },
])(
  'prints all shots and adjusted cumulative scores for $eventType, including the last series',
  ({ eventType, counts, boundary }) => {
    const total = counts.reduce((sum, n) => sum + n, 0);
    const shots = Array.from({ length: total }, (_, i) =>
      eventType === 'R3P_FINAL' ? 9 + (i % 2) : Number(i % 3 !== 0),
    );
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
    let start = 0;
    const ends = counts.map((size) => (start += size));
    const seriesScores = ends.map((end, index) => sum(shots.slice(end - counts[index]!, end)) - (index === 1 ? 1 : 0));
    const row = {
      rank: 1,
      firingPointNumber: 1,
      playerName: 'Champion',
      affiliation: 'Club',
      remarks: '',
      stage1Shots: shots.slice(0, boundary),
      stage1Total: sum(shots.slice(0, boundary)) - 1,
      stage2Shots: shots.slice(boundary),
      stage2Total: sum(shots.slice(boundary)),
      seriesShotCounts: counts,
      seriesScores,
      totalScore: sum(shots) - 1,
    };
    const { container } = render(
      <FinalResultSheet
        championship={{ name: 'Cup', date: 'August 29, 2026', venue: 'Range' }}
        event={{ name: 'Final', eventType }}
        results={[
          row,
          {
            ...row,
            rank: 8,
            firingPointNumber: 2,
            playerName: 'Eliminated',
            stage2Shots: [],
            stage2Total: 0,
            totalScore: row.stage1Total,
            eliminatedAtShot: boundary,
            seriesShotCounts: counts.slice(0, ends.indexOf(boundary) + 1),
            seriesScores: seriesScores.slice(0, ends.indexOf(boundary) + 1),
          },
        ]}
      />,
    );
    const texts = (selector: string) => Array.from(container.querySelectorAll(selector), (cell) => cell.textContent);
    expect(texts('thead .header-row-2 th')).toEqual(ends.map(String));
    expect(container.querySelector('thead .col-stage1')).toHaveAttribute('colspan', String(ends.indexOf(boundary) + 1));
    expect(texts('tbody .result-row-cumulative:not(.eliminated) .cumulative-cell')).toEqual(
      ends.map((end, i) => (sum(shots.slice(0, end)) - (i > 0 ? 1 : 0)).toFixed(1)),
    );
    expect(texts('tbody .result-row-cumulative.eliminated .col-stage2-cumulative')).toEqual(
      ends.filter((end) => end > boundary).map(() => '—'),
    );
    const printed = counts.flatMap((size, index) =>
      texts('tbody .result-row-shot:not(.eliminated) .shot-cell:nth-child(' + (index + 1) + ')').slice(0, size),
    );
    expect(printed).toEqual(shots.map((value) => value.toFixed(1)));
  },
);

it('keeps each 24-shot finalist and all five shot rows in a single print group', () => {
  const results = Array.from({ length: 8 }, (_, i) => ({
    rank: i + 1,
    firingPointNumber: i + 1,
    playerName: 'Athlete-' + (i + 1),
    affiliation: 'Club',
    remarks: '',
    stage1Shots: Array.from({ length: 10 }, () => 10),
    stage1Total: 100,
    stage2Shots: Array.from({ length: 14 }, () => 10),
    stage2Total: 140,
    totalScore: 240,
  }));
  const { container } = render(
    <FinalResultSheet
      championship={{ name: 'Cup', date: 'August 29, 2026', venue: 'Range' }}
      event={{ name: 'Final', eventType: 'AR60_FINAL' }}
      results={results}
    />,
  );
  const groups = container.querySelectorAll('tbody.break-inside-avoid');
  expect(groups).toHaveLength(8);
  groups.forEach((group, i) => {
    expect(group.querySelector('.col-name')).toHaveTextContent('Athlete-' + (i + 1));
    expect(group.querySelectorAll('.result-row-shot')).toHaveLength(5);
    expect([...group.querySelectorAll('.shot-cell')].filter((cell) => cell.textContent === '10.0')).toHaveLength(24);
  });
});
