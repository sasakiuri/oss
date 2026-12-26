// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Pure range reconciliation, used on archive snapshots and live venue sequences.

/** Reconcile the closed interval without enumerating potentially absent 64-bit sequence numbers. */
export function archiveRecoveryRequest(seal, sourceInstanceId, observed) {
  let next = BigInt(seal.firstSeq);
  const end = BigInt(seal.finalSeq);
  const missingRanges = [];
  let disputed = false;
  const missing = (from, to) => missingRanges.push({ firstSeq: String(from), finalSeq: String(to) });
  const seqs = [...observed.keys()].map(BigInt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const seq of seqs) {
    if (seq > end || observed.get(String(seq)) === null) disputed = true;
    if (seq < next || seq > end) continue;
    if (seq > next) missing(next, seq - 1n);
    next = seq + 1n;
  }
  if (next <= end) missing(next, end);
  return {
    sealId: seal.sealId,
    segmentId: seal.segmentId,
    streamId: seal.streamId,
    sourceInstanceId,
    sourceGeneration: seal.sourceGeneration,
    state: disputed ? 'REVIEW_REQUIRED' : missingRanges.length ? 'RETRANSMISSION_REQUESTED' : 'COMPLETE',
    missingRanges,
  };
}
