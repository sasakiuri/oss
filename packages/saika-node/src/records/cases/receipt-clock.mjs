// SPDX-License-Identifier: Apache-2.0
// @ts-check

export function compareReceiptClocks(from, to, allowedDriftMs) {
  const hold = (state) => ({ state, elapsedNs: null });
  if (!from.sequence || !to.sequence || !from.sample || !to.sample) return hold('CLOCK_EVIDENCE_UNAVAILABLE');
  if (BigInt(to.sequence) <= BigInt(from.sequence)) return hold('RECEIPT_ORDER_REVERSED');
  if (from.sample.clockEpoch !== to.sample.clockEpoch) return hold('CLOCK_EPOCH_CHANGED');
  const startLow = BigInt(from.sample.beforeNs),
    startHigh = BigInt(from.sample.afterNs);
  const endLow = BigInt(to.sample.beforeNs),
    endHigh = BigInt(to.sample.afterNs);
  if (startHigh < startLow || endHigh < endLow || endLow < startHigh) return hold('CLOCK_EVIDENCE_UNAVAILABLE');
  const minimum = endLow - startHigh,
    maximum = endHigh - startLow;
  const nsPerMs = 1000000n;
  const wall = BigInt(Date.parse(to.enteredAt) - Date.parse(from.enteredAt)) * nsPerMs;
  // Both UTC readings have millisecond resolution. Their difference can lose up to one millisecond.
  const allowance = (allowedDriftMs + 1n) * nsPerMs;
  if (wall + allowance < minimum || wall - allowance > maximum) return hold('WALL_CLOCK_REVIEW_REQUIRED');
  return { state: 'SAME_EPOCH', elapsedNs: { minimum: String(minimum), maximum: String(maximum) } };
}

export function assessReceiptInterval(from, to, allowedDriftMs, intervening) {
  const allowed = BigInt(allowedDriftMs);
  const overall = compareReceiptClocks(from, to, allowed);
  if (overall.state !== 'SAME_EPOCH') return overall;
  let previous = from;
  for (const receipt of intervening()) {
    const adjacent = compareReceiptClocks(previous, receipt, allowed);
    if (adjacent.state !== 'SAME_EPOCH') return adjacent;
    if (previous !== from) {
      const cumulative = compareReceiptClocks(from, receipt, allowed);
      if (cumulative.state !== 'SAME_EPOCH') return cumulative;
    }
    previous = receipt;
  }
  if (previous !== from) {
    const last = compareReceiptClocks(previous, to, allowed);
    if (last.state !== 'SAME_EPOCH') return last;
  }
  return overall;
}
