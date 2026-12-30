// SPDX-License-Identifier: Apache-2.0
import type { DeadlinePolicy, TemporalEvidence } from '@sasakiuri/saika-protocol/v3';
import { utcMilliseconds } from '@sasakiuri/saika-protocol/v3/source-time';

type Rule = Pick<DeadlinePolicy, 'trigger' | 'fixedAt' | 'durationSeconds' | 'boundary'>;
type Time = Pick<TemporalEvidence, 'occurredAt' | 'uncertaintyMs' | 'basis'>;

function instant(utc: string) {
  const ms = utcMilliseconds(utc);
  if (!Number.isFinite(ms)) return null;
  // Keep the remaining UTC fraction for an exact boundary comparison.
  const submillisecond = (utc.match(/\.(\d+)Z$/)?.[1] ?? '').slice(3).replace(/0+$/, '');
  return { ms: BigInt(ms), submillisecond };
}

function observed(time: Time | null) {
  if (!time?.occurredAt || time.uncertaintyMs === null || time.basis === 'UNKNOWN') return null;
  const point = instant(time.occurredAt);
  return point && { ...point, uncertainty: BigInt(time.uncertaintyMs) };
}

function compare(ms: bigint, tail: string, otherMs: bigint, otherTail: string) {
  if (ms !== otherMs) return ms < otherMs ? -1 : 1;
  if (tail === otherTail) return 0;
  return tail < otherTail ? -1 : 1;
}

export function compareAppealDeadline(rule: Rule, receipt: Time, personalService: Time | null) {
  const review = 'Official time review required';
  const filed = observed(receipt);
  if (!filed || rule.boundary === 'OFFICIAL_REVIEW') return review;
  let anchor;
  let interval = 0n;
  if (rule.trigger === 'FIXED_TIME' && rule.fixedAt) {
    const fixed = instant(rule.fixedAt);
    if (!fixed) return review;
    anchor = { ...fixed, uncertainty: 0n };
  } else if (rule.trigger === 'PERSONAL_NOTICE' && rule.durationSeconds !== null) {
    anchor = observed(personalService);
    if (
      !anchor ||
      compare(
        filed.ms - filed.uncertainty,
        filed.submillisecond,
        anchor.ms + anchor.uncertainty,
        anchor.submillisecond,
      ) < 0
    )
      return review;
    interval = BigInt(rule.durationSeconds) * 1000n;
  } else {
    return review;
  }
  const cutoff = anchor.ms + interval;
  const latest = compare(
    filed.ms + filed.uncertainty,
    filed.submillisecond,
    cutoff - anchor.uncertainty,
    anchor.submillisecond,
  );
  const earliest = compare(
    filed.ms - filed.uncertainty,
    filed.submillisecond,
    cutoff + anchor.uncertainty,
    anchor.submillisecond,
  );
  if (latest < 0 || (latest === 0 && rule.boundary === 'INCLUSIVE')) return 'Within the stated time limit';
  if (earliest > 0 || (earliest === 0 && rule.boundary === 'EXCLUSIVE')) return 'After the stated time limit';
  return review;
}
