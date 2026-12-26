// SPDX-License-Identifier: Apache-2.0
import type { CompetitionStateDto, DirectorMembershipDto, SessionMode } from '@/shared/ipc/contracts';
import type { InterruptionStatus } from '@/shared/ipc/schemas/common';
import { isInterruptionStopped } from '@/shared/types/LaneInterruptionStatus';
import type { Phase } from '@/shared/types/Phase';

interface MembershipState {
  membership: DirectorMembershipDto | null;
  hydrated: boolean;
  hydrationFailed: boolean;
}

/** The loaded Director membership, or why it is unavailable. */
function loadedMembership({ membership, hydrated, hydrationFailed }: MembershipState): DirectorMembershipDto | string {
  if (hydrationFailed) return 'Director membership could not be loaded';
  if (!hydrated || !membership) return 'Director membership is not yet available';
  return membership;
}

// A loaded null means the series has no athlete controls. A failed first read can
// name a newer competition than the last full snapshot shown on screen.
export type TargetControlRead =
  | { status: 'loaded'; value: CompetitionStateDto['athleteTargetControl']; retryCompetitionId?: never }
  | { status: 'unavailable' | 'loading'; retryCompetitionId: string | null; value?: never };

interface TargetContext {
  phase: Phase;
  targetControl: TargetControlRead;
}

export function targetControlUnavailable({ phase, targetControl }: TargetContext): boolean {
  return targetControl.status !== 'loaded' && (phase === 'ACTIVE' || targetControl.retryCompetitionId !== null);
}

export function canRetryTargetControl(competition: TargetContext): boolean {
  return competition.targetControl.status === 'unavailable' && targetControlUnavailable(competition);
}

/** Renderer permission shared by local progress actions and competition-type choices. */
export function localProgressControls(
  membershipState: MembershipState,
  action: 'progress' | 'sighting' | 'match' = 'progress',
  competition?: TargetContext & {
    interruption?: { status: InterruptionStatus } | null;
  },
): { allowed: boolean; reason: string | undefined } {
  if (competition && targetControlUnavailable(competition) && action !== 'progress') {
    return {
      allowed: false,
      reason:
        competition.targetControl.status === 'loading'
          ? 'Target controls are loading'
          : 'Target controls are unavailable. Press either mode button to retry.',
    };
  }
  const control = competition?.phase === 'ACTIVE' ? (competition.targetControl.value ?? null) : null;
  if (control && action !== 'progress') {
    const allowed = action === 'sighting' ? control.sightingAllowed : control.matchAllowed;
    return {
      allowed,
      reason: allowed
        ? undefined
        : control.officialSighting
          ? 'Official sighting is in progress'
          : action === 'sighting'
            ? 'Sighting is unavailable after the first Match shot of this series'
            : control.matchUnavailableReason === 'SIGHTING_REQUIRED'
              ? 'Switch to Sighting before selecting Match.'
              : 'This position change allows Sighting only',
    };
  }
  const membership = loadedMembership(membershipState);
  if (typeof membership === 'string') return { allowed: false, reason: membership };
  const stopped = isInterruptionStopped(competition?.interruption?.status);
  if (stopped && (action === 'progress' || membership.competitionId === null)) {
    return {
      allowed: false,
      reason: membership.competitionId
        ? 'Await Director instruction'
        : 'Finish the stopped saved run before starting again',
    };
  }
  if (membership.competitionId !== null) {
    return { allowed: false, reason: 'Competition progress is controlled by Director' };
  }
  return { allowed: true, reason: undefined };
}

/** The competition state the progress buttons and keys read. */
export interface ProgressCompetition {
  competitionId: string | null;
  phase: Phase;
  scored: boolean;
  interruption?: { status: InterruptionStatus } | null;
  targetControl: TargetControlRead;
}

/** The shots of the current session the confirmations depend on. */
export interface ProgressSession {
  shotCount: number;
  currentSeriesStartIndex: number;
}

/** The three progress buttons, which Numpad 1, 2 and 3 press. */
export type ProgressAction = 'sighting' | 'match' | 'nextStage';

/** One command sent to main; a later step runs only while local progress is still allowed. */
export type ProgressStep =
  | { readonly command: 'startStage' | 'endStage' | 'advanceStage' | 'startNextSeries'; readonly competitionId: string }
  | { readonly command: 'switchMode'; readonly mode: SessionMode };

/** What pressing a progress button or its key does. */
export type ProgressCommand =
  | { readonly kind: 'none' }
  | { readonly kind: 'retryTargetControl' }
  | { readonly kind: 'selectTargetMode'; readonly mode: SessionMode }
  | {
      readonly kind: 'progress';
      readonly steps: readonly ProgressStep[];
      /** Asked before the steps run (null when they run at once). */
      readonly confirmation: string | null;
      /** Preparation restarts the display shot numbers once the steps succeed. */
      readonly resetsPreparationNumbers: boolean;
    };

/** How a progress button looks. */
export interface ProgressButton {
  label: string;
  enabled: boolean;
  /** Why local progress or the target controls do not allow the action. */
  reason: string | undefined;
  /** The button shows the current mode. */
  active: boolean;
  /** A click on the disabled button retries loading the target controls. */
  retriesWhileDisabled: boolean;
}

const NONE: ProgressCommand = { kind: 'none' };

function nextStageAction({ phase, scored }: ProgressCompetition) {
  return phase === 'ACTIVE' && !scored ? 'endStage' : phase === 'SERIES_COMPLETE' ? 'advanceStage' : null;
}

/** Null leaves the previous error alone. An empty command still clears it when the key is pressed. */
function standaloneSteps(action: ProgressAction, competition: ProgressCompetition): readonly ProgressStep[] | null {
  const { competitionId, phase, scored } = competition;
  if (competitionId === null)
    return action === 'nextStage'
      ? null
      : [{ command: 'switchMode', mode: action === 'sighting' ? 'SIGHTING' : 'MATCH' }];
  if (phase === 'FINISHED') return null;
  if (action === 'sighting') return [{ command: 'startStage', competitionId }];
  if (action === 'nextStage') {
    const command = nextStageAction(competition);
    return command ? [{ command, competitionId }] : [];
  }
  if (phase === 'ACTIVE' && !scored)
    return [
      { command: 'endStage', competitionId },
      { command: 'advanceStage', competitionId },
      { command: 'startNextSeries', competitionId },
    ];
  // A completed series still points at its last shot. Advance before starting
  // to avoid resetting the counters on the series that just ended.
  if (phase === 'SERIES_COMPLETE')
    return [
      { command: 'advanceStage', competitionId },
      { command: 'startNextSeries', competitionId },
    ];
  if (phase === 'SERIES_ENTERED' || phase === 'STAGE_ENTERED') return [{ command: 'startNextSeries', competitionId }];
  return [];
}

function permissionOf(action: ProgressAction, membershipState: MembershipState, competition: ProgressCompetition) {
  return localProgressControls(membershipState, action === 'nextStage' ? 'progress' : action, competition);
}

/** The athlete target control of the running series, when the athlete chooses the mode. */
function athleteControl(competition: ProgressCompetition) {
  return competition.phase === 'ACTIVE' ? (competition.targetControl.value ?? null) : null;
}

/** Labels, enabled and active states of the three progress buttons. */
export function localProgressButtons(
  membershipState: MembershipState,
  competition: ProgressCompetition,
): Record<ProgressAction, ProgressButton> {
  const { competitionId, phase, scored } = competition;
  const unavailable = targetControlUnavailable(competition);
  const athlete = athleteControl(competition);
  const enabled = (action: ProgressAction) => Boolean(standaloneSteps(action, competition)?.length);
  const next = nextStageAction(competition);
  const running = competitionId !== null && phase === 'ACTIVE';
  const modeButton = (action: 'sighting' | 'match', label: string, standaloneActive: boolean): ProgressButton => {
    const permission = permissionOf(action, membershipState, competition);
    const mode = action === 'sighting' ? 'SIGHTING' : 'MATCH';
    return {
      label,
      enabled: permission.allowed && (athlete !== null || enabled(action)),
      reason: permission.reason,
      active: !unavailable && (athlete ? athlete.effective === mode : standaloneActive),
      retriesWhileDisabled: unavailable,
    };
  };
  const nextStage = permissionOf('nextStage', membershipState, competition);
  return {
    sighting: modeButton('sighting', athlete ? 'Sighting' : 'Preparation', running && !scored),
    match: modeButton('match', 'Match', running && scored),
    nextStage: {
      label: next === 'endStage' ? 'End Preparation' : next === 'advanceStage' ? 'Advance' : 'Next Stage',
      enabled: nextStage.allowed && enabled('nextStage'),
      reason: nextStage.reason,
      active: false,
      retriesWhileDisabled: false,
    },
  };
}

function confirmationFor(
  action: ProgressAction,
  competition: ProgressCompetition,
  session: ProgressSession,
): string | null {
  const { competitionId, phase, scored } = competition;
  if (action === 'nextStage') return null;
  const shotsInSeries = session.shotCount > session.currentSeriesStartIndex;
  if (competitionId === null) {
    if (phase === 'FINISHED' || !shotsInSeries) return null;
    return action === 'sighting' ? 'Start a new Preparation series?' : 'Start a new Match series?';
  }
  if (action === 'match')
    return phase === 'ACTIVE' && !scored && shotsInSeries ? 'End preparation and start the match?' : null;
  if (phase === 'IDLE' || session.shotCount === 0) return null;
  return phase === 'ACTIVE'
    ? 'End this session and wait to start again? The current session will be saved as finished.'
    : 'End this session and start the first stage again? The current session will be saved as finished.';
}

/**
 * What a progress button or its key does now. Without permission it only retries loading the target controls when
 * they are unavailable; the athlete's series selects the target mode; a finished competition does nothing.
 */
export function localProgressCommand(
  action: ProgressAction,
  membershipState: MembershipState,
  competition: ProgressCompetition,
  session: ProgressSession,
): ProgressCommand {
  if (!permissionOf(action, membershipState, competition).allowed) {
    const retry = action !== 'nextStage' && canRetryTargetControl(competition);
    return retry ? { kind: 'retryTargetControl' } : NONE;
  }
  const steps = standaloneSteps(action, competition);
  if (!steps) return NONE;
  if (action !== 'nextStage' && athleteControl(competition)) {
    return { kind: 'selectTargetMode', mode: action === 'sighting' ? 'SIGHTING' : 'MATCH' };
  }
  return {
    kind: 'progress',
    steps,
    confirmation: confirmationFor(action, competition, session),
    resetsPreparationNumbers: action === 'sighting',
  };
}
