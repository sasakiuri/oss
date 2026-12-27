import {
  finalRecoveryStatus,
  type FinalRecoveryCase,
  type FinalRecoveryEntry,
  type FinalRecoveryRemedy,
} from './FinalRecoveryCase';
import { allowanceSubjectKind, is25mFinalProfile } from '@/shared/finalRecoveryProfiles';
import { finalRecoveryDecisions, isP25FinalEstReplacement } from './FinalRecoveryDecisions';

export type { FinalRecoveryAllowanceSubject } from './FinalRecoveryCase';

export interface FinalRecoveryAuthorizationContext {
  readonly recovery: FinalRecoveryCase;
  readonly entries: readonly FinalRecoveryEntry[];
  readonly history: readonly { recovery: FinalRecoveryCase; entries: readonly FinalRecoveryEntry[] }[];
  readonly remedy: FinalRecoveryRemedy;
  readonly shotCount?: number;
}

/** Consumer-owned boundary; local procedures can supply a different policy. */
export interface IFinalRecoveryAuthorizationPolicy {
  assertAuthorized(context: FinalRecoveryAuthorizationContext): void;
}

const malfunctionFiring = new Set<FinalRecoveryRemedy>(['REPEAT_SINGLE_SHOT', 'REPEAT_SERIES', 'COMPLETE_SERIES']);

type PreviousCase = FinalRecoveryAuthorizationContext['history'][number];

/** Validates an official remedy; never classifies a malfunction or applies a score. */
export class IssfFinalRecoveryAuthorizationPolicy implements IFinalRecoveryAuthorizationPolicy {
  assertAuthorized(context: FinalRecoveryAuthorizationContext): void {
    const { recovery, entries, remedy, shotCount } = context;
    if (recovery.procedureProfile === 'GENERAL') return;
    if (
      isP25FinalEstReplacement(recovery) &&
      remedy === 'COMPLETE_SERIES' &&
      shotCount !== undefined &&
      shotCount !== 1
    )
      throw new Error('P25 Final EST replacement authorizes one missing shot under 6.17.1.8(b)');
    const ruling = finalRecoveryDecisions(entries).ruling?.classification;
    if (recovery.incidentType === 'MALFUNCTION') {
      assertMalfunctionRemedy(context, ruling);
      return;
    }
    if (remedy === 'OTHER' || remedy === 'CONTINUE') return;
    if (recovery.incidentType === 'INCORRECT_COMMAND' && ruling !== 'COMMAND_CONFIRMED')
      throw new Error('Confirm the incorrect command before authorizing its correction');
    if (recovery.incidentType === 'EST_FAILURE' && ruling !== 'TARGET_MALFUNCTION') {
      if (recovery.phase === 'SIGHTING' && remedy === 'FIRE_TEST_SHOT') return;
      throw new Error('Confirm a target malfunction before authorizing EST recovery');
    }
  }
}

function assertMalfunctionRemedy(
  { recovery, entries, remedy, history }: FinalRecoveryAuthorizationContext,
  ruling: FinalRecoveryEntry['classification'] | undefined,
): void {
  if (remedy === 'APPLY_RULE_PENALTY' && ruling !== 'NON_ALLOWABLE_MALFUNCTION') {
    throw new Error('The malfunction penalty requires a NON-ALLOWABLE ruling');
  }
  if (!malfunctionFiring.has(remedy)) return;
  if (ruling !== 'ALLOWABLE_MALFUNCTION') {
    throw new Error('Malfunction recovery firing requires an ALLOWABLE ruling');
  }
  if (
    entries.some((entry) => entry.type === 'REMEDY_AUTHORIZED' && entry.remedy && malfunctionFiring.has(entry.remedy))
  ) {
    throw new Error('Recovery firing is already authorized for this malfunction; use the existing authorization');
  }
  assertUnusedAllowance(recovery, history);
}

function assertUnusedAllowance(recovery: FinalRecoveryCase, history: readonly PreviousCase[]): void {
  const subject = recovery.allowanceSubject;
  const expectedKind = allowanceSubjectKind(recovery.procedureProfile);
  if (!subject || subject.kind !== expectedKind) {
    throw new Error(
      `A confirmed ${expectedKind.toLowerCase()} identity is required before authorizing malfunction recovery`,
    );
  }
  const is25m = is25mFinalProfile(recovery.procedureProfile);
  for (const candidate of history) {
    if (!countsForFinal(recovery, candidate)) continue;
    const other = candidate.recovery.allowanceSubject;
    if (other && (other.kind !== subject.kind || other.key !== subject.key)) continue;

    // An unbound legacy ruling cannot prove an unused allowance, even after a Lane change.
    const countNonAllowable = !other || is25m;
    const counted = candidate.entries.some(
      (entry) =>
        entry.type === 'JURY_RULING' &&
        (entry.classification === 'ALLOWABLE_MALFUNCTION' ||
          (countNonAllowable && entry.classification === 'NON_ALLOWABLE_MALFUNCTION')),
    );
    if (!counted) continue;
    if (!other) throw new Error('Review unbound legacy malfunction records before authorizing recovery');
    throw new Error('The athlete or team has already used its malfunction allowance in this Final');
  }
}

function countsForFinal(current: FinalRecoveryCase, { recovery, entries }: PreviousCase): boolean {
  if (recovery.id === current.id || recovery.incidentType !== 'MALFUNCTION' || recovery.phase === 'SIGHTING')
    return false;
  if (finalRecoveryStatus(entries) === 'VOID') return false;
  return !current.finalRunId || !recovery.finalRunId || current.finalRunId === recovery.finalRunId;
}
