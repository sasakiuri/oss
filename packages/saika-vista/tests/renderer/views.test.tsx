// SPDX-License-Identifier: Apache-2.0
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { AudienceView } from '../../src/renderer/Audience';
import { Target } from '../../src/renderer/Target';
import {
  clockDisplay,
  filteredShots,
  pageAt,
  publicationLabel,
  scoreText,
  selectedSlots,
} from '../../src/renderer/viewModel';
import type { AudienceState, SnapshotEntry } from '../../src/shared/model';
import { publishedSnapshot, screenConfig, snapshot } from '../fixtures';

const entry = (): SnapshotEntry => ({ snapshot: snapshot(), state: 'live', receivedAt: Date.now(), error: null });
afterEach(cleanup);
describe('audience presentation integrity', () => {
  it('waits for the selected standings before publication and after losing that source', () => {
    const published = { ...entry(), snapshot: publishedSnapshot() };
    const other = { ...published, snapshot: { ...published.snapshot, sourceId: 'other-director' } };
    const value: AudienceState = {
      config: { ...screenConfig(), view: 'ranking' },
      entries: [other],
      identifyUntil: 0,
    };
    const { rerender } = render(<AudienceView state={value} />);
    expect(screen.getByRole('heading', { name: 'Waiting for published standings' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    rerender(<AudienceView state={{ ...value, entries: [other, published] }} />);
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByText('Earlier relay winner')).toBeInTheDocument();

    rerender(<AudienceView state={value} />);
    expect(screen.getByText('Waiting for published standings')).toBeInTheDocument();
    expect(screen.queryByText('Earlier relay winner')).not.toBeInTheDocument();
  });

  it.each([
    ['OFFICIAL', 'Official'],
    ['DRAFT', 'Draft'],
    ['UNVERIFIED', 'Unverified'],
  ] as const)(
    'renders the complete %s Final scope using result names, scores, ranks and classifications',
    (state, label) => {
      const e = { ...entry(), snapshot: publishedSnapshot() };
      e.snapshot.ranking!.state = state;
      const config = { ...screenConfig(), view: 'final' as const, autoRotate: false, slots: 1 };
      config.selections[0]!.participantIds = ['lane-one'];
      const value = { config, entries: [e], identifyUntil: 0 };
      const { container, rerender } = render(<AudienceView state={value} />);
      expect(screen.getByText('Earlier relay winner')).toBeInTheDocument();
      expect(screen.getByText('Earlier club')).toBeInTheDocument();
      expect(screen.getByText('600.0')).toBeInTheDocument();
      expect(screen.getByText('Page 1 / 2')).toBeInTheDocument();
      expect(screen.getByText(`Competition ranking · ${label}`)).toBeInTheDocument();
      expect(container.querySelector('svg')).toBeNull();
      expect(screen.queryByText('Current run athlete')).not.toBeInTheDocument();
      expect(screen.queryByText('10.2')).not.toBeInTheDocument();
      rerender(<AudienceView state={{ ...value, config: { ...config, page: 1 } }} />);
      expect(screen.getByText('Published athlete')).toBeInTheDocument();
      expect(screen.getByText('Published club')).toBeInTheDocument();
      expect(screen.getByText('590.0')).toBeInTheDocument();
      expect(screen.getByText('2', { selector: '.rank-number' })).toBeInTheDocument();
      expect(screen.getByText('RPO')).toBeInTheDocument();
      expect(screen.getByText('Page 2 / 2')).toBeInTheDocument();
      rerender(<AudienceView state={{ ...value, config: { ...config, autoRotate: true } }} elapsed={5000} />);
      expect(screen.getByText('Published athlete')).toBeInTheDocument();
    },
  );

  it('keeps Final result rows through publication changes, paused updates and reconfirmation', () => {
    const e = { ...entry(), snapshot: publishedSnapshot() };
    const value = {
      config: { ...screenConfig(), view: 'final' as const },
      entries: [e],
      identifyUntil: 0,
    };
    const { rerender } = render(<AudienceView state={value} />);
    expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
    const reviewed = {
      ...e,
      snapshot: { ...e.snapshot, revision: 2, ranking: { ...e.snapshot.ranking!, state: 'REVIEW_REQUIRED' as const } },
    };
    rerender(<AudienceView state={{ ...value, entries: [reviewed] }} />);
    expect(screen.getByText('Competition ranking · Review required')).toBeInTheDocument();
    expect(screen.getByText('600.0')).toBeInTheDocument();
    for (const state of ['stale', 'saved'] as const) {
      rerender(<AudienceView state={{ ...value, entries: [{ ...e, state }] }} />);
      expect(screen.queryByText(/Official/)).not.toBeInTheDocument();
      expect(screen.getByText(/publication unconfirmed/)).toBeInTheDocument();
      expect(screen.getByText('600.0')).toBeInTheDocument();
      expect(screen.getByText('590.0')).toBeInTheDocument();
    }
    rerender(<AudienceView state={value} />);
    expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
  });

  it.each(['live', 'reference'] as const)(
    'keeps targets, competition progress and assigned places in %s Final',
    (kind) => {
      const e = entry();
      e.snapshot.participants[0]!.status = 'Eliminated · rank 8 · after shot 12';
      e.snapshot.ranking = {
        scope: 'Current competition',
        kind,
        revision: '1',
        state: 'DRAFT',
        rows: [{ id: 'athlete-one', rank: 8, name: 'Athlete', affiliation: null, total: 10.2, classification: null }],
      };
      const { container } = render(
        <AudienceView state={{ config: { ...screenConfig(), view: 'final' }, entries: [e], identifyUntil: 0 }} />,
      );
      expect(container.querySelector('[data-shot-id="shot-one"]')).not.toBeNull();
      expect(screen.getByText('MATCH', { selector: '.mode-label' })).toBeInTheDocument();
      expect(screen.getByText('Eliminated · rank 8 · after shot 12')).toBeInTheDocument();
      expect(screen.getByText('Rank').parentElement).toHaveTextContent('8');
      expect(screen.getByText('10.2', { selector: '.athlete-total > strong' })).toBeInTheDocument();
    },
  );
  it('keeps unknown scores distinct from actual zero and preserves the source scoring precision', () => {
    expect(scoreText(null)).toBe('—');
    expect(scoreText(undefined)).toBe('—');
    expect(scoreText(0, snapshot().definition)).toBe('0.0');
    expect(scoreText(10.9, snapshot().definition)).toBe('10.9');
  });
  it('draws source millimetre geometry with y up, never plots missing coordinates, and distinguishes the latest locator', () => {
    const data = snapshot();
    const original = data.participants[0]!.shots[0]!;
    const shots = [
      { ...original, x: 2, y: 3 },
      { ...original, id: 'missing', sequence: 2, x: null, y: null, score: 0 },
    ];
    const { container, rerender } = render(<Target definition={data.definition} shots={shots} zoom={2} />);
    const dot = container.querySelector('[data-shot-id="shot-one"]');
    expect(dot).toHaveAttribute('cx', '2');
    expect(dot).toHaveAttribute('cy', '-3');
    expect(dot).toHaveAttribute('r', '2.25');
    expect(container.querySelector('[data-ring="10"]')).toHaveAttribute('r', '0.25');
    expect(container.querySelector('[data-shot-id="missing"]')).toBeNull();
    expect(container.querySelector('[data-latest-helper]')).toBeNull();
    expect(screen.getByText('1 without coordinates')).toBeInTheDocument();
    rerender(<Target definition={data.definition} shots={[{ ...original, x: 25, y: 1 }]} zoom={2} />);
    expect(screen.getByText('1 outside view')).toBeInTheDocument();
    expect(container.querySelector('[data-latest-helper]')).toHaveAttribute('fill', 'none');
    expect(container.querySelector('[data-latest-helper]')).toHaveAttribute('stroke-dasharray');
  });
  it('uses the same last entry as the score card when the highest sequence is repeated', () => {
    const e = entry();
    const participant = e.snapshot.participants[0]!;
    const shot = participant.shots[0]!;
    participant.shots = [
      { ...shot, id: 'earlier', sequence: 2, x: 1, y: 1 },
      { ...shot, id: 'later', sequence: 2, x: 4, y: 2, score: 9.3 },
      { ...shot, sequence: 1 },
    ];
    const config = { ...screenConfig(), shotFilter: 'all' as const };
    const { container, rerender } = render(<AudienceView state={{ config, entries: [e], identifyUntil: 0 }} />);
    expect(screen.getByText('Shot 2').parentElement).toHaveTextContent('9.3');
    expect(container.querySelectorAll('[data-latest-helper]')).toHaveLength(1);
    expect(container.querySelector('[data-latest-helper]')).toHaveAttribute('cx', '4');
    const copy = structuredClone(e);
    Object.assign(copy.snapshot.participants[0]!.shots[1]!, { x: null, y: null });
    rerender(<AudienceView state={{ config, entries: [copy], identifyUntil: 0 }} />);
    expect(screen.getByText('Shot 2').parentElement).toHaveTextContent('9.3');
    expect(container.querySelector('[data-latest-helper]')).toBeNull();
  });

  it('rescales rings and labels when only the zoom changes on a copied target', () => {
    const { definition } = snapshot();
    const { container, rerender } = render(<Target definition={definition} shots={[]} zoom={1} />);
    expect(container.querySelector('[data-ring="1"]')).toHaveAttribute('stroke-width', '0.4');
    expect(container.querySelector('g[font-size]')).toHaveAttribute('font-size', '3.2');

    rerender(<Target definition={structuredClone(definition)} shots={[]} zoom={2} />);
    expect(container.querySelector('[data-ring="1"]')).toHaveAttribute('stroke-width', '0.2');
    expect(container.querySelector('g[font-size]')).toHaveAttribute('font-size', '1.6');
  });

  it('refreshes individual history marks, including a change of latest status on an otherwise identical mark', () => {
    const { definition, participants } = snapshot();
    const original = participants[0]!.shots[0]!;
    let shots = [
      { ...original, id: 'first' },
      { ...original, id: 'second', sequence: 2 },
    ];
    const { container, rerender } = render(<Target definition={definition} shots={shots} zoom={1} />);
    const circle = (id: string) => container.querySelector(`[data-shot-id="${id}"]`);
    const redraw = (change: Partial<typeof original>) => {
      shots = structuredClone([{ ...shots[0]!, ...change }, shots[1]!]);
      rerender(<Target definition={structuredClone(definition)} shots={shots} zoom={1} />);
    };

    const second = circle('second')!;
    const dimmed = circle('first')!.getAttribute('fill');
    expect(second.getAttribute('fill')).not.toBe(dimmed);
    redraw({ sequence: 3 });
    expect(second).toHaveAttribute('fill', dimmed);
    expect(circle('first')?.nextElementSibling).toHaveTextContent('3');
    expect(circle('first')?.parentElement?.querySelector('[data-latest-helper]')).toBeInTheDocument();
    const oldColor = circle('first')!.getAttribute('fill');
    redraw({ score: 9 });
    expect(circle('first')).not.toHaveAttribute('fill', oldColor);
    redraw({ recorded: false });
    expect(circle('first')).toHaveAttribute('fill-opacity', '0.4');
    redraw({ corrected: true });
    expect(circle('first')).toHaveAttribute('stroke', '#ff795c');
    redraw({ y: 8 });
    expect(circle('first')).toHaveAttribute('cy', '-8');
    redraw({ x: null });
    expect(circle('first')).toBeNull();
    expect(container.querySelector('[data-latest-helper]')).toBeNull();
    redraw({ x: 3, id: 'replacement' });
    expect(circle('replacement')).toHaveAttribute('cx', '3');
    expect(circle('second')).toBe(second);
    const updated = structuredClone(definition);
    updated.target.shotDiameter = 6;
    rerender(<Target definition={updated} shots={shots} zoom={1} />);
    expect(second).toHaveAttribute('r', '3');
    const stroke = second.getAttribute('stroke-width');
    rerender(<Target definition={updated} shots={shots} zoom={2} />);
    expect(second).not.toHaveAttribute('stroke-width', stroke);
  });

  it('reflects older shot corrections and geometry changes when IPC replaces the target data', () => {
    const { definition, participants } = snapshot();
    const first = participants[0]!.shots[0]!;
    const shots = [first, { ...first, id: 'latest', sequence: 2 }];
    const { container, rerender } = render(<Target definition={definition} shots={shots} zoom={1} />);
    const copy = structuredClone({ definition, shots });
    rerender(<Target {...copy} zoom={1} />);

    const corrected = [{ ...first, x: 5, corrected: true, recorded: false }, shots[1]!];
    rerender(<Target definition={copy.definition} shots={corrected} zoom={1} />);
    const older = container.querySelector('[data-shot-id="shot-one"]');
    expect(older).toHaveAttribute('cx', '5');
    expect(older).toHaveAttribute('stroke', '#ff795c');
    expect(older).toHaveAttribute('fill-opacity', '0.4');

    const revised = structuredClone(definition);
    revised.target.rings[0]!.diameter = 2;
    rerender(<Target definition={revised} shots={corrected} zoom={1} />);
    expect(container.querySelector('[data-ring="10"]')).toHaveAttribute('r', '1');
    rerender(<Target definition={{ ...revised, name: 'Updated' }} shots={corrected} zoom={1} />);
    expect(screen.getByRole('img', { name: /Updated target/ })).toBeInTheDocument();
  });

  it('keeps a missing fixed lane in its configured slot and follows athlete IDs through a lane change', () => {
    const config = screenConfig();
    config.selections[0]!.participantIds = ['lane-one', 'absent-lane'];
    let slots = selectedSlots(config, [entry()]);
    expect(slots.map((s) => s.participant?.id)).toEqual(['athlete-one', undefined]);
    const moved = entry();
    moved.snapshot.participants[0]!.laneId = 'lane-two';
    slots = selectedSlots(config, [moved]);
    expect(slots.every((s) => !s.participant)).toBe(true);
    config.selections[0]!.follow = 'athlete';
    config.selections[0]!.participantIds = ['athlete-one'];
    expect(selectedSlots(config, [moved])[0]!.participant?.laneId).toBe('lane-two');
  });
  it('keeps source order by default and respects repeated, missing and reordered athlete selections', () => {
    const current = entry();
    const first = current.snapshot.participants[0]!;
    const second = { ...first, id: 'athlete-two', laneId: 'lane-two' };
    current.snapshot.participants.push(second);
    const config = screenConfig();
    expect(selectedSlots(config, [current]).map((s) => [s.requestedId, s.participant])).toEqual([
      [first.laneId, first],
      [second.laneId, second],
    ]);
    expect(selectedSlots(config, []).map((s) => s.key)).toEqual(['0:waiting']);
    const selection = config.selections[0]!;
    selection.follow = 'athlete';
    selection.participantIds = [second.id, 'absent', first.id, second.id];
    const slots = selectedSlots(config, [current]);
    expect(slots.map((s) => s.requestedId)).toEqual(selection.participantIds);
    expect(slots.map((s) => s.participant)).toEqual([second, undefined, first, second]);
  });
  it('resolves both IDs, retaining the first receipt and the order of repeated selections', () => {
    const config = screenConfig();
    const selection = config.selections[0]!;
    const first = { ...selection, sourceId: 'one:two', subjectId: 'three' };
    const second = { ...selection, sourceId: 'one', subjectId: 'two:three' };
    const third = { ...selection, sourceId: 'one', subjectId: 'three' };
    const receipts = [third, first, second, first].map(({ sourceId, subjectId }) => {
      const receipt = entry();
      receipt.snapshot.sourceId = sourceId;
      receipt.snapshot.subjectId = subjectId;
      return receipt;
    });
    config.selections = [first];
    const single = selectedSlots(config, receipts);
    expect(single.map((slot) => slot.key)).toEqual(['0:lane-one']);
    expect(single[0]!.selection).toBe(first);
    expect(single[0]!.entry).toBe(receipts[1]);
    config.selections = [second, first, third, { ...first, subjectId: 'missing' }, second];
    const slots = selectedSlots(config, receipts);
    expect(slots.map((slot) => slot.key)).toEqual([
      '0:lane-one',
      '1:lane-one',
      '2:lane-one',
      '3:waiting',
      '4:lane-one',
    ]);
    for (const [index, expected] of [receipts[2], receipts[1], receipts[0], undefined, receipts[2]].entries()) {
      expect(slots[index]!.selection).toBe(config.selections[index]);
      expect(slots[index]!.entry).toBe(expected);
    }
  });
  it('selects current stage, series and mode without changing authoritative totals', () => {
    const p = snapshot().participants[0]!;
    const shot = p.shots[0]!;
    p.shots = [
      shot,
      { ...shot, id: 'sighting', sequence: 2, mode: 'sighting' },
      { ...shot, id: 'older-stage', sequence: 3, stage: 1 },
      { ...shot, id: 'current', sequence: 4 },
    ];
    const config = { ...screenConfig(), shotFilter: 'series' as const };
    expect(filteredShots(p, config).map((s) => s.id)).toEqual(['shot-one', 'current']);
    expect(filteredShots(p, { ...config, shotFilter: 'recent', recentShots: 2 }).map((s) => s.id)).toEqual([
      'older-stage',
      'current',
    ]);
    expect(p.total).toBe(10.2);
    expect(p.shots).toHaveLength(4);
  });
  it('sorts out-of-order shots stably within the current mode without reordering the source', () => {
    const p = snapshot().participants[0]!;
    const shot = p.shots[0]!;
    p.shots = [
      { ...shot, id: 'a', sequence: 3 },
      { ...shot, id: 'other', sequence: 1, mode: 'sighting' },
      { ...shot, id: 'b', sequence: 3 },
      { ...shot, id: 'c', sequence: 2 },
    ];
    const config = { ...screenConfig(), shotFilter: 'all' as const };
    expect(filteredShots(p, config).map((s) => s.id)).toEqual(['c', 'a', 'b']);
    expect(p.shots.map((s) => s.id)).toEqual(['a', 'other', 'b', 'c']);
  });
  it.each(['sighting', 'match', 'shoot-off'] as const)('keeps every shot filter within the current %s mode', (mode) => {
    const p = snapshot().participants[0]!;
    const shot = p.shots[0]!;
    p.mode = mode;
    p.shots = [
      { ...shot, id: 'sighting', mode: 'sighting', sequence: 1 },
      { ...shot, id: 'match', mode: 'match', sequence: 2 },
      { ...shot, id: 'shoot-off', mode: 'shoot-off', sequence: 3 },
    ];
    for (const shotFilter of ['all', 'series', 'recent'] as const)
      expect(filteredShots(p, { ...screenConfig(), shotFilter }).map((s) => s.id)).toEqual([mode]);
    expect(p.shots).toHaveLength(3);
    expect(p.total).toBe(10.2);
  });
  it.each(['all', 'series', 'recent'] as const)(
    'numbers match shots across series before applying the %s filter, without counting sighting fire',
    (shotFilter) => {
      const e = entry();
      const p = e.snapshot.participants[0]!;
      const first = p.shots[0]!;
      p.shots = [
        { ...first, id: 'second', sequence: 4, series: 1, score: 9.7 },
        { ...first, id: 'trial', sequence: 1, mode: 'sighting', recorded: false },
        { ...first, sequence: 2 },
        { ...first, id: 'additional-trial', sequence: 3, mode: 'sighting', recorded: false },
      ];
      p.shotCount = 2;
      p.total = 19.9;
      p.currentSeries = 1;
      p.series.push({ stage: 0, index: 1, total: 9.7 });
      const config = { ...screenConfig(), shotFilter, recentShots: 1 };
      const { container } = render(<AudienceView state={{ config, entries: [e], identifyUntil: 0 }} />);

      expect(screen.getByText('Match total · 2 shots')).toBeInTheDocument();
      expect(screen.getByText('Shot 2')).toBeInTheDocument();
      expect(container.querySelector('[data-shot-id="second"] + text')).toHaveTextContent('2');
      expect([...container.querySelectorAll('.shot-strip small')].map((node) => node.textContent)).toEqual(
        shotFilter === 'all' ? ['1', '2'] : ['2'],
      );
      expect(p.shots.map((shot) => shot.sequence)).toEqual([4, 1, 2, 3]);
    },
  );
  it('counts earlier stages and other series when numbering a visible subset of a match', () => {
    const p = snapshot().participants[0]!;
    const shot = p.shots[0]!;
    p.shots = [
      { ...shot, id: 'trial', mode: 'sighting', sequence: 1, recorded: false },
      { ...shot, id: 'earlier', sequence: 2, stage: 0, series: 1 },
      { ...shot, id: 'first', sequence: 3, stage: 1, series: 0 },
      { ...shot, id: 'next', sequence: 4, stage: 1, series: 1 },
      { ...shot, id: 'latest', sequence: 5, stage: 1, series: 1 },
    ];
    p.shotCount = 4;
    p.currentStage = 1;
    p.currentSeries = 1;
    const config = screenConfig();
    expect(filteredShots(p, { ...config, shotFilter: 'series' }).map((s) => s.sequence)).toEqual([3, 4]);
    expect(filteredShots(p, { ...config, shotFilter: 'recent', recentShots: 3 }).map((s) => s.sequence)).toEqual([
      2, 3, 4,
    ]);
    expect(p.shots.map((s) => s.sequence)).toEqual([1, 2, 3, 4, 5]);
  });
  it.each(['partial', 'unconfirmed count', 'missing shot', 'unrecorded'] as const)(
    'preserves the source sequence when match numbering is uncertain (%s)',
    (reason) => {
      const p = snapshot().participants[0]!;
      const first = p.shots[0]!;
      p.shots = [
        { ...first, id: 'trial', mode: 'sighting', recorded: false },
        { ...first, sequence: 2, recorded: reason !== 'unrecorded' },
      ];
      p.historyComplete = reason !== 'partial';
      if (reason === 'unconfirmed count') p.shotCount = null;
      if (reason === 'missing shot') p.shotCount = 2;
      expect(filteredShots(p, screenConfig())).toEqual([p.shots[1]]);
    },
  );
  it('does not present the last sighting shot as a match shot after a mode transition', () => {
    const e = entry();
    e.snapshot.participants[0]!.shots[0]!.mode = 'sighting';
    const { container } = render(<AudienceView state={{ config: screenConfig(), entries: [e], identifyUntil: 0 }} />);
    expect(screen.getByText('MATCH', { selector: '.mode-label' })).toBeInTheDocument();
    expect(screen.getByText('No shots')).toBeInTheDocument();
    expect(container.querySelector('[data-shot-id]')).toBeNull();
  });
  it('uses independent stable pagination and covers the final partial page', () => {
    const config = { ...screenConfig(), slots: 4, pageSeconds: 5 };
    expect(pageAt(config, 10, 0)).toMatchObject({ page: 0, pages: 3, start: 0 });
    expect(pageAt(config, 10, 10000)).toMatchObject({ page: 2, start: 8 });
    expect(pageAt(config, 10, 15000)).toMatchObject({ page: 0, start: 0 });
    expect(pageAt({ ...config, autoRotate: false, page: 2 }, 10, 15000).page).toBe(2);
    expect(pageAt({ ...config, view: 'focus' }, 10, 5000)).toMatchObject({ page: 1, slots: 1 });
  });
  it('shows the event and clock of the visible page regardless of source arrival order', () => {
    const first = entry();
    first.snapshot.clock = {
      generation: 'g',
      revision: 1,
      state: 'running',
      label: 'First clock',
      remainingMs: 60000,
      sampledAt: first.snapshot.capturedAt,
    };
    const second = entry();
    second.snapshot.sourceId = 'lane-two';
    second.snapshot.label = 'Lane 2 · Air pistol';
    second.snapshot.phase = 'PREPARATION';
    second.snapshot.clock = { ...first.snapshot.clock, label: 'Second clock' };
    const config = { ...screenConfig(), slots: 1 };
    config.selections.push({ ...config.selections[0]!, sourceId: 'lane-two' });
    const state = { config, entries: [second, first], identifyUntil: 0 };
    const { rerender } = render(<AudienceView state={state} />);
    const header = within(screen.getByRole('banner'));
    expect(header.getByText(first.snapshot.label)).toBeInTheDocument();
    expect(header.getByText('First clock')).toBeInTheDocument();
    rerender(<AudienceView state={state} elapsed={5000} />);
    expect(header.getByText(second.snapshot.label)).toBeInTheDocument();
    expect(header.getByText('PREPARATION')).toBeInTheDocument();
    expect(header.getByText('Second clock')).toBeInTheDocument();
    rerender(<AudienceView state={{ ...state, entries: [first] }} elapsed={5000} />);
    expect(header.getByText('Waiting for competition')).toBeInTheDocument();
    expect(header.queryByText('First clock')).not.toBeInTheDocument();
    rerender(<AudienceView state={{ ...state, config: { ...config, slots: 2 } }} />);
    expect(header.getByText(config.name)).toBeInTheDocument();
    expect(header.getByText('Multiple sessions')).toBeInTheDocument();
    expect(header.queryByText(/clock/i)).not.toBeInTheDocument();
  });
  it.each(['sighting', 'shoot-off'] as const)(
    'does not attach a match series total to the current %s series',
    (mode) => {
      const e = entry();
      const p = e.snapshot.participants[0]!;
      p.mode = mode;
      p.series = [{ stage: p.currentStage, index: p.currentSeries, total: 52.1 }];
      p.shots.push({ ...p.shots[0]!, id: mode, mode, score: 10.9, sequence: 2 });
      render(<AudienceView state={{ config: screenConfig(), entries: [e], identifyUntil: 0 }} />);
      const currentSeries = screen.getByText(
        mode === 'sighting' ? 'Sighting series 1' : 'Shoot-off series 1',
      ).parentElement!;
      expect(within(currentSeries).getByText('—')).toBeInTheDocument();
      expect(within(currentSeries).queryByText('52.1')).not.toBeInTheDocument();
      const matchStage = screen.getByText('Match · Match sum').parentElement!;
      expect(within(matchStage).getByText('52.1')).toBeInTheDocument();
      expect(screen.getByText('Match total · 1 shot')).toBeInTheDocument();
      expect(screen.getByText('10.9', { selector: '.shot-summary > strong' })).toBeInTheDocument();
    },
  );
  it('shows a stage total only when every series in that stage is known, including zero scores', () => {
    const source = entry();
    source.snapshot.participants[0]!.series = [
      { stage: 0, index: 0, total: 0 },
      { stage: 0, index: 1, total: null },
      { stage: 1, index: 0, total: 98.3 },
    ];
    const config = screenConfig();
    const show = (data: SnapshotEntry) => <AudienceView state={{ config, entries: [data], identifyUntil: 0 }} />;
    const { rerender } = render(show(source));
    const stage = screen.getByText('Match sum').parentElement!;
    const series = screen.getByText('Series 1').parentElement!;
    expect(stage).toHaveTextContent('—');
    expect(series).toHaveTextContent('0.0');
    const next = structuredClone(source);
    next.snapshot.participants[0]!.series[1]!.total = 52.4;
    rerender(show(next));
    expect(stage).toHaveTextContent('52.4');
    expect(series).toHaveTextContent('0.0');
  });
  it('updates the Final rank independently of the participant and removes it in target view', () => {
    const source = entry();
    const config = { ...screenConfig(), view: 'final' as const };
    const standing = (rank: number): SnapshotEntry => ({
      ...source,
      snapshot: {
        ...source.snapshot,
        ranking: {
          scope: 'Current competition',
          kind: 'live',
          revision: String(rank),
          state: 'DRAFT',
          rows: [{ id: 'athlete-one', rank, name: 'Athlete', affiliation: null, total: 10.2, classification: 'RPO' }],
        },
      },
    });
    const value = { config, entries: [standing(3)], identifyUntil: 0 };
    const { rerender } = render(<AudienceView state={value} />);
    expect(screen.getByText('Rank').parentElement).toHaveTextContent('3 RPO');
    const updated = { ...value, entries: [standing(2)] };
    rerender(<AudienceView state={updated} />);
    expect(screen.getByText('Rank').parentElement).toHaveTextContent('2 RPO');
    rerender(<AudienceView state={{ ...updated, config: screenConfig() }} />);
    expect(screen.queryByText('Rank')).not.toBeInTheDocument();
  });
  it('keeps an initial sighting count distinct from confirmed match totals', () => {
    const e = entry();
    e.snapshot.definition.stages[0]!.scored = false;
    const p = e.snapshot.participants[0]!;
    p.mode = 'sighting';
    p.total = null;
    p.shotCount = 5;
    p.series = [];
    render(<AudienceView state={{ config: screenConfig(), entries: [e], identifyUntil: 0 }} />);
    expect(screen.getByText('Total · 5 shots')).toBeInTheDocument();
    expect(screen.queryByText('Match total · 5 shots')).not.toBeInTheDocument();
    expect(screen.getByText('SIGHTING', { selector: '.mode-label' })).toBeInTheDocument();
  });
  it('updates the oldest visible score, its flags and the scoring format on a fresh receipt', () => {
    const current = entry();
    const participant = current.snapshot.participants[0]!;
    const shot = participant.shots[0]!;
    participant.shots = Array.from({ length: 11 }, (_, i) => ({
      ...shot,
      id: `shot-${i + 1}`,
      sequence: i + 1,
      score: 9,
    }));
    const value = { config: screenConfig(), entries: [current], identifyUntil: 0 };
    const { rerender } = render(<AudienceView state={value} />);
    const strip = () => within(screen.getByLabelText('Recent scores'));
    expect(strip().queryByTitle('Shot 1')).toBeNull();
    expect(strip().getByTitle('Shot 2')).toHaveTextContent('9.0');

    const corrected = structuredClone(current);
    const oldest = corrected.snapshot.participants[0]!.shots[1]!;
    oldest.score = 8;
    rerender(<AudienceView state={{ ...value, entries: [corrected] }} />);
    expect(strip().getByTitle('Shot 2')).toHaveTextContent('8.0');
    const flagged = structuredClone(corrected);
    Object.assign(flagged.snapshot.participants[0]!.shots[1]!, { recorded: false, corrected: true });
    rerender(<AudienceView state={{ ...value, entries: [flagged] }} />);
    const title = 'Shot 2 · corrected · not recorded';
    expect(strip().getByTitle(title)).toHaveClass('corrected', 'unrecorded');
    const ring = structuredClone(flagged);
    ring.snapshot.definition.scoring = 'RING';
    rerender(<AudienceView state={{ ...value, entries: [ring] }} />);
    expect(strip().getByText('8', { selector: 'span' })).toBe(strip().getByTitle(title));
  });

  it('redraws the participant details after a clock tick when the display data changes', () => {
    const source = entry();
    const now = source.receivedAt;
    const participant = source.snapshot.participants[0]!;
    source.snapshot.capturedAt = now;
    participant.clock = {
      generation: 'g',
      revision: 2,
      state: 'running',
      remainingMs: 34_000,
      sampledAt: now,
      label: 'Stage',
    };
    participant.affiliation = 'Club A';
    const config = screenConfig();
    const state = { config, entries: [source], identifyUntil: 0 };
    const { rerender } = render(<AudienceView state={state} now={now} />);
    expect(screen.getByText('Club A')).toBeInTheDocument();
    rerender(<AudienceView state={state} now={now + 1000} />);
    expect(screen.getByText('00:33')).toBeInTheDocument();
    const next = structuredClone(source);
    Object.assign(next.snapshot.participants[0]!, {
      affiliation: 'Club B',
      name: 'Second name',
      total: 0,
      status: 'Finished',
    });
    next.snapshot.definition.scoring = 'RING';
    rerender(<AudienceView state={{ ...state, entries: [next] }} now={now + 1000} />);
    expect(screen.queryByText('Club A')).not.toBeInTheDocument();
    expect(screen.getByText('Club B')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Second name' })).toBeInTheDocument();
    expect(screen.getByText('State').parentElement).toHaveTextContent('Finished');
    expect(screen.getByText(/Match total/).parentElement?.querySelector('strong')).toHaveTextContent(/^0$/);
  });

  it('keeps the view, zoom and page labels in sync when switching to result rows', () => {
    const source = entry();
    const config = { ...screenConfig(), zoom: 1, shotFilter: 'all' as const };
    const value = { config, entries: [source], identifyUntil: 0 };
    const { container, rerender } = render(<AudienceView state={value} />);
    const footer = container.querySelector('.audience-footer')!;
    expect(footer).toHaveTextContent('All shots · Full target');
    expect(footer).toHaveTextContent('Page 1 / 1');
    rerender(<AudienceView state={{ ...value, config: { ...config, shotFilter: 'series', zoom: 2 } }} />);
    expect(footer).toHaveTextContent('Current series · 2× zoom');
    rerender(<AudienceView state={{ ...value, config: { ...config, shotFilter: 'recent', recentShots: 3 } }} />);
    expect(footer).toHaveTextContent('Recent 3 shots · Full target');
    rerender(<AudienceView state={{ ...value, config: { ...config, view: 'ranking' } }} />);
    expect(footer.textContent).toBe(config.name);
  });

  it('ticks the clock independently and redraws targets on filtering, zoom and corrections', () => {
    const current = entry();
    const now = current.receivedAt;
    current.snapshot.capturedAt = now;
    const participant = current.snapshot.participants[0]!;
    participant.clock = {
      generation: 'g',
      revision: 1,
      state: 'running',
      remainingMs: 60_000,
      sampledAt: now - 250,
      label: 'Match',
    };
    participant.shots.push({ ...participant.shots[0]!, id: 'shot-two', sequence: 2 });
    const value = { config: screenConfig(), entries: [current], identifyUntil: 0 };
    const { container, rerender } = render(<AudienceView state={value} now={now} />);
    expect(screen.getByText('01:00')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /2 located shots/ })).toBeInTheDocument();
    rerender(<AudienceView state={value} now={now + 749} />);
    expect(screen.getByText('01:00')).toBeInTheDocument();
    rerender(<AudienceView state={value} now={now + 750} />);
    expect(screen.getByText('00:59')).toBeInTheDocument();
    rerender(<AudienceView state={value} now={now + 1000} />);
    expect(screen.getByText('00:59')).toBeInTheDocument();

    const config = { ...value.config, shotFilter: 'recent' as const, recentShots: 1, zoom: 2 };
    rerender(<AudienceView state={{ ...value, config }} now={now + 1000} />);
    expect(screen.getByRole('img', { name: /2 times zoom, 1 located shots/ })).toBeInTheDocument();
    expect(container.querySelector('[data-shot-id="shot-one"]')).toBeNull();
    const corrected = structuredClone(current);
    corrected.snapshot.revision++;
    Object.assign(corrected.snapshot.participants[0]!.shots[1]!, { x: 3, corrected: true });
    const updated = { ...value, config, entries: [corrected] };
    rerender(<AudienceView state={updated} now={now + 2000} />);
    expect(container.querySelector('[data-shot-id="shot-two"]')).toHaveAttribute('cx', '3');
    expect(screen.getByText('Corrected')).toBeInTheDocument();
    rerender(<AudienceView state={updated} now={now + 5000} />);
    expect(screen.getByText('00:55')).toBeInTheDocument();
    rerender(<AudienceView state={updated} now={now + 5001} />);
    expect(screen.getByText('Clock unconfirmed')).toBeInTheDocument();
    expect(screen.getByText('Updates paused')).toBeInTheDocument();
  });
  it('counts down only a confirmed live clock with a sane source and receipt time', () => {
    const e = entry();
    e.receivedAt = 10000;
    e.snapshot.capturedAt = 10000;
    const clock = {
      generation: 'g',
      revision: 1,
      state: 'running' as const,
      label: 'Match',
      remainingMs: 60000,
      sampledAt: 10000,
    };
    expect(clockDisplay(clock, e, 12000)).toMatchObject({ value: '00:58', confirmed: true });
    expect(clockDisplay(clock, { ...e, state: 'saved' }, 12000)).toMatchObject({
      value: '01:00',
      confirmed: false,
      label: 'Clock unconfirmed',
    });
    expect(clockDisplay(clock, e, 20000)).toMatchObject({ value: '01:00', confirmed: false });
    expect(clockDisplay({ ...clock, sampledAt: 13000 }, e, 12000)?.confirmed).toBe(false);
    expect(clockDisplay({ ...clock, state: 'stopped' }, e, 12000)).toMatchObject({ value: '01:00', confirmed: false });
    expect(clockDisplay({ ...clock, sampledAt: 0 }, e, 12000)).toMatchObject({ value: '00:48', confirmed: true });
  });
  it.each(['targets', 'ranking', 'final'] as const)('shows unavailable clocks explicitly in the %s view', (view) => {
    const e = entry();
    e.snapshot.ranking = { scope: 'Competition', kind: 'live', revision: 'r1', state: 'DRAFT', rows: [] };
    const { container, rerender } = render(
      <AudienceView state={{ config: { ...screenConfig(), view }, entries: [e], identifyUntil: 0 }} />,
    );
    expect(screen.getAllByText('Clock unavailable').length).toBeGreaterThan(0);
    for (const clock of container.querySelectorAll('.audience-clock')) {
      expect(clock).toHaveTextContent('Clock unavailable');
      expect(clock.querySelector('strong')).toBeNull();
      expect(clock).not.toHaveClass('confirmed');
    }
    rerender(
      <AudienceView state={{ config: { ...screenConfig(), view, standby: true }, entries: [e], identifyUntil: 0 }} />,
    );
    expect(screen.queryByText('Clock unavailable')).not.toBeInTheDocument();
  });
  it('shows an unranked row and clears it when switching to an empty target grid', () => {
    const data = { ...entry(), snapshot: publishedSnapshot() };
    const value: AudienceState = {
      config: { ...screenConfig(), view: 'ranking' },
      entries: [data],
      identifyUntil: 0,
    };
    data.snapshot.ranking!.rows[0]!.rank = null;
    const { rerender } = render(<AudienceView state={value} />);
    expect(screen.getByText('—', { selector: '.rank-number' })).toBeInTheDocument();
    const empty = { ...screenConfig(), selections: [] };
    rerender(<AudienceView state={{ ...value, config: empty }} />);
    expect(screen.getByRole('heading', { name: 'Waiting for competition' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it.each(['ranking', 'final'] as const)('updates %s freshness and pages on ticks without a new receipt', (view) => {
    const current = { ...entry(), snapshot: publishedSnapshot() };
    const now = current.receivedAt;
    const value: AudienceState = {
      config: { ...screenConfig(), view, slots: 1 },
      entries: [current],
      identifyUntil: 0,
    };
    const { rerender } = render(<AudienceView state={value} now={now} />);
    expect(screen.getByText('Earlier relay winner')).toBeInTheDocument();
    rerender(<AudienceView state={value} now={now + 5000} elapsed={5000} />);
    expect(screen.getByText('Published athlete')).toBeInTheDocument();
    expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
    rerender(<AudienceView state={value} now={now + 5001} elapsed={5001} />);
    expect(screen.getByText('Published athlete')).toBeInTheDocument();
    expect(screen.getByText(/publication unconfirmed/)).toBeInTheDocument();
    rerender(<AudienceView state={value} now={now - 1} elapsed={10000} />);
    expect(screen.getByText('Earlier relay winner')).toBeInTheDocument();
    expect(screen.getByText(/publication unconfirmed/)).toBeInTheDocument();
  });

  it('rechecks live target data on each visible page without changing its saved receipt', () => {
    const first = entry();
    const now = first.receivedAt;
    const second = entry();
    second.receivedAt = now + 4500;
    second.snapshot.sourceId = 'lane-two';
    second.snapshot.label = 'Second lane';
    const config = { ...screenConfig(), slots: 1 };
    config.selections.push({ ...config.selections[0]!, sourceId: 'lane-two' });
    const value = { config, entries: [second, first], identifyUntil: 0 };
    const { rerender } = render(<AudienceView state={value} now={now} />);
    expect(screen.getByText('Live')).toBeInTheDocument();
    rerender(<AudienceView state={value} now={now + 5001} elapsed={5001} />);
    expect(screen.getByText('Second lane', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('Live')).toBeInTheDocument();
    rerender(<AudienceView state={value} now={now + 10000} elapsed={10000} />);
    expect(screen.getByText('Updates paused')).toBeInTheDocument();
    expect(first.state).toBe('live');
    expect(second.state).toBe('live');
  });

  it('never labels saved, stale, or overdue rankings as currently Official', () => {
    const e = entry();
    e.snapshot.ranking = {
      scope: 'Relay 1',
      kind: 'competition',
      revision: 'r1',
      state: 'OFFICIAL',
      rows: [{ id: 'athlete-one', rank: 2, name: 'Athlete A', affiliation: null, total: 0, classification: null }],
    };
    expect(publicationLabel(e)).toContain('Official');
    for (const state of ['saved', 'stale', 'syncing'] as const)
      expect(publicationLabel({ ...e, state })).not.toContain('Official');
    const value: AudienceState = {
      config: { ...screenConfig(), view: 'ranking' },
      entries: [e],
      identifyUntil: 0,
    };
    render(<AudienceView state={value} now={e.receivedAt + 6000} />);
    expect(screen.queryByText(/Official/)).not.toBeInTheDocument();
    expect(screen.getByText(/publication unconfirmed/)).toBeInTheDocument();
    expect(screen.getByText('0.0')).toBeInTheDocument();
  });
  it('preserves partial-history status and exposes no audience controls or raw source errors', () => {
    const e = entry();
    e.snapshot.participants[0]!.historyComplete = false;
    e.error = 'SECRET: raw internal URL failure';
    render(<AudienceView state={{ config: screenConfig(), entries: [e], identifyUntil: 0 }} />);
    expect(screen.getByText(/Partial history/)).toBeInTheDocument();
    expect(screen.getByText(e.snapshot.participants[0]!.name!)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText(/SECRET/)).not.toBeInTheDocument();
  });
  it.each(['stale', 'partial'] as const)(
    'keeps %s lane data from confirming live standings without changing published competition results',
    (condition) => {
      const e = entry();
      if (condition === 'stale') e.snapshot.participants[0]!.dataState = 'stale';
      else e.snapshot.participants[0]!.historyComplete = false;
      e.snapshot.ranking = {
        scope: 'Competition',
        kind: 'live',
        revision: 'r1',
        state: 'OFFICIAL',
        rows: [],
      };
      for (const kind of ['live', 'reference'] as const) {
        e.snapshot.ranking.kind = kind;
        expect(publicationLabel(e)).toContain('publication unconfirmed');
        expect(publicationLabel(e)).not.toContain('Official');
      }
      e.snapshot.ranking.kind = 'competition';
      expect(publicationLabel(e)).toBe('Competition ranking · Official');
    },
  );
  it('keeps an upstream stale Lane clock unconfirmed without stopping another live Lane', () => {
    const e = entry();
    const now = e.receivedAt;
    e.snapshot.capturedAt = now;
    e.snapshot.participants[0]!.dataState = 'stale';
    e.snapshot.participants[0]!.clock = {
      generation: 'g',
      revision: 1,
      state: 'running',
      label: 'Match',
      remainingMs: 60000,
      sampledAt: now - 10000,
    };
    e.snapshot.participants.push({
      ...structuredClone(e.snapshot.participants[0]!),
      id: 'healthy-athlete',
      laneId: 'healthy-lane',
      name: 'Healthy athlete',
      dataState: 'live',
      clock: { ...e.snapshot.participants[0]!.clock, sampledAt: now },
    });
    render(<AudienceView state={{ config: screenConfig(), entries: [e], identifyUntil: 0 }} now={now + 1000} />);
    expect(screen.getByText('Clock unconfirmed')).toBeInTheDocument();
    expect(screen.getByText('01:00')).toBeInTheDocument();
    expect(screen.getByText('Updates paused')).toBeInTheDocument();
    const healthy = within(screen.getByRole('heading', { name: 'Healthy athlete' }).closest('article')!);
    expect(healthy.getByText('Live')).toBeInTheDocument();
    expect(healthy.getByText('00:59')).toBeInTheDocument();
    expect(healthy.queryByText('Clock unconfirmed')).not.toBeInTheDocument();
  });
  it('expires identification into the current configuration, including a standby change made during identification', () => {
    const e = entry();
    const value: AudienceState = { config: screenConfig(), entries: [e], identifyUntil: 15000 };
    const { container, rerender } = render(<AudienceView state={value} now={12000} />);
    expect(container.querySelector('.identify-overlay')).not.toBeNull();
    rerender(
      <AudienceView state={{ ...value, config: { ...value.config, standby: true, revision: 2 } }} now={16000} />,
    );
    expect(container.querySelector('.identify-overlay')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Standby' })).toBeInTheDocument();
    expect(screen.queryByText('10.2')).not.toBeInTheDocument();
  });
});
