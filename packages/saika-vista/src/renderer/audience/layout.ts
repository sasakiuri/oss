// SPDX-License-Identifier: Apache-2.0
import { findEntry, sameSubject, type ScreenConfig, type SnapshotEntry } from '../../shared/model';
import { displayedEntry, pageAt, selectedSlots, usesRankingRows, type DisplaySlot } from '../viewModel';

/** Resolve selections once per IPC update. The display clock only moves the page and ages visible entries. */
export function audienceLayout(config: ScreenConfig, entries: SnapshotEntry[]) {
  const resultRows = usesRankingRows(config, entries);
  const first = config.selections[0];
  const ranking = resultRows && first ? findEntry(entries, first) : undefined;
  // A single ranking has its own pagination. With multiple selections the grid still determines the header.
  const skipTargets = config.standby || (resultRows && config.selections.length === 1);
  const slots = skipTargets ? [] : selectedSlots(config, entries);
  return { config, slots, resultRows, ranking };
}

function visibleSlot(slot: DisplaySlot, now: number): DisplaySlot {
  if (!slot.entry) return slot;
  const entry = displayedEntry(slot.entry, now);
  return entry === slot.entry ? slot : { ...slot, entry };
}

export function audiencePage(layout: ReturnType<typeof audienceLayout>, elapsed: number, now: number) {
  const { config, slots, ranking } = layout;
  const page = pageAt(config, slots.length, elapsed);
  const capacity = Math.min(page.slots, slots.length);
  const columns = Math.max(1, Math.ceil(Math.sqrt(capacity)));
  const rows = Math.max(1, Math.ceil(capacity / columns));
  const visible = slots.slice(page.start, page.start + page.slots).map((slot) => visibleSlot(slot, now));
  const rankingEntry = ranking && displayedEntry(ranking, now);
  // A subject's phase and clock apply only to its own page, regardless of arrival order.
  const first = visible[0];
  const mixed = first && visible.some((slot) => !sameSubject(first.selection, slot.selection));
  const selectedEntry = mixed ? undefined : first ? first.entry : rankingEntry;
  return { page, columns, rows, visible, mixed, selectedEntry, rankingEntry };
}
