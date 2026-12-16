// SPDX-License-Identifier: MIT
import type { CompetitionStateDto, DirectorMembershipDto, SessionMode } from '@/shared/ipc/contracts';
import type { InterruptionStatus } from '@/shared/ipc/schemas/common';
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

/** Renderer permission shared by local progress actions and competition-type choices. */
export function localProgressControls(
  membershipState: MembershipState,
  action: 'progress' | 'sighting' | 'match' = 'progress',
  competition?: {
    phase: Phase;
    interruption?: { status: InterruptionStatus } | null;
    athleteTargetControl: CompetitionStateDto['athleteTargetControl'];
    athleteTargetControlPending?: boolean;
    athleteTargetControlLoaded?: boolean;
  },
): { allowed: boolean; reason: string | undefined } {
  if (
    action === 'progress' &&
    (competition?.interruption?.status === 'PAUSED' || competition?.interruption?.status === 'RESUME_PENDING')
  ) {
    const membership = loadedMembership(membershipState);
    if (typeof membership === 'string') return { allowed: false, reason: membership };
    return {
      allowed: false,
      reason: membership.competitionId
        ? 'Await Director instruction'
        : 'Finish the stopped saved run before starting again',
    };
  }
  if (competition?.phase === 'ACTIVE' && !competition.athleteTargetControlLoaded && action !== 'progress') {
    return {
      allowed: false,
      reason: competition.athleteTargetControlPending
        ? 'Target controls are loading'
        : 'Target controls are unavailable. Press either mode button to retry.',
    };
  }
  const control = competition?.phase === 'ACTIVE' ? competition.athleteTargetControl : null;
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
  athleteTargetControl: CompetitionStateDto['athleteTargetControl'];
  athleteTargetControlPending: boolean;
  athleteTargetControlLoaded: boolean;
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

/** Which buttons the standalone progress allows in each phase, apart from the permission. */
function enabledByPhase(competition: ProgressCompetition): Record<ProgressAction, boolean> {
  const { phase, scored } = competition;
  if (competition.competitionId === null) return { sighting: true, match: true, nextStage: false };
  switch (phase) {
    case 'IDLE':
      return { sighting: true, match: false, nextStage: false };
    case 'ACTIVE':
      return { sighting: true, match: !scored, nextStage: !scored };
    case 'SERIES_COMPLETE':
      return { sighting: true, match: true, nextStage: true };
    case 'SERIES_ENTERED':
    case 'STAGE_ENTERED':
      return { sighting: true, match: true, nextStage: false };
    case 'FINISHED':
      return { sighting: false, match: false, nextStage: false };
  }
}

function permissionOf(action: ProgressAction, membershipState: MembershipState, competition: ProgressCompetition) {
  return localProgressControls(membershipState, action === 'nextStage' ? 'progress' : action, competition);
}

/** The athlete target control of the running series, when the athlete chooses the mode. */
function athleteControl(competition: ProgressCompetition) {
  return competition.phase === 'ACTIVE' ? competition.athleteTargetControl : null;
}

/** Labels, enabled and active states of the three progress buttons. */
export function localProgressButtons(
  membershipState: MembershipState,
  competition: ProgressCompetition,
): Record<ProgressAction, ProgressButton> {
  const { competitionId, phase, scored } = competition;
  const unavailable = phase === 'ACTIVE' && !competition.athleteTargetControlLoaded;
  const athlete = athleteControl(competition);
  const enabled = enabledByPhase(competition);
  const running = competitionId !== null && phase === 'ACTIVE';
  const modeButton = (action: 'sighting' | 'match', label: string, standaloneActive: boolean): ProgressButton => {
    const permission = permissionOf(action, membershipState, competition);
    const mode = action === 'sighting' ? 'SIGHTING' : 'MATCH';
    return {
      label,
      enabled: permission.allowed && (athlete !== null || enabled[action]),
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
      label: phase === 'ACTIVE' && !scored ? 'End Preparation' : phase === 'SERIES_COMPLETE' ? 'Advance' : 'Next Stage',
      enabled: nextStage.allowed && enabled.nextStage,
      reason: nextStage.reason,
      active: false,
      retriesWhileDisabled: false,
    },
  };
}

function preparationCommand(competition: ProgressCompetition, session: ProgressSession): ProgressCommand {
  const { competitionId, phase } = competition;
  if (competitionId === null) {
    return {
      kind: 'progress',
      steps: [{ command: 'switchMode', mode: 'SIGHTING' }],
      confirmation:
        phase !== 'FINISHED' && session.shotCount > session.currentSeriesStartIndex
          ? 'Start a new Preparation series?'
          : null,
      resetsPreparationNumbers: true,
    };
  }
  return {
    kind: 'progress',
    steps: [{ command: 'startStage', competitionId }],
    confirmation:
      phase === 'IDLE' || session.shotCount === 0
        ? null
        : phase === 'ACTIVE'
          ? 'End this session and wait to start again? The current session will be saved as finished.'
          : 'End this session and start the first stage again? The current session will be saved as finished.',
    resetsPreparationNumbers: true,
  };
}

function matchCommand(competition: ProgressCompetition, session: ProgressSession): ProgressCommand {
  const { competitionId, phase, scored } = competition;
  const shotsInSeries = session.shotCount > session.currentSeriesStartIndex;
  if (competitionId === null) {
    return {
      kind: 'progress',
      steps: [{ command: 'switchMode', mode: 'MATCH' }],
      confirmation: phase !== 'FINISHED' && shotsInSeries ? 'Start a new Match series?' : null,
      resetsPreparationNumbers: false,
    };
  }
  const commands: ReadonlyArray<'endStage' | 'advanceStage' | 'startNextSeries'> =
    phase === 'ACTIVE'
      ? scored
        ? []
        : ['endStage', 'advanceStage', 'startNextSeries']
      : phase === 'SERIES_COMPLETE' || phase === 'SERIES_ENTERED' || phase === 'STAGE_ENTERED'
        ? ['startNextSeries']
        : [];
  return {
    kind: 'progress',
    steps: commands.map((command) => ({ command, competitionId })),
    confirmation: phase === 'ACTIVE' && !scored && shotsInSeries ? 'End preparation and start the match?' : null,
    resetsPreparationNumbers: false,
  };
}

function nextStageCommand(competition: ProgressCompetition): ProgressCommand {
  const { competitionId, phase, scored } = competition;
  if (competitionId === null) return NONE;
  const command = phase === 'ACTIVE' && !scored ? 'endStage' : phase === 'SERIES_COMPLETE' ? 'advanceStage' : null;
  return {
    kind: 'progress',
    steps: command ? [{ command, competitionId }] : [],
    confirmation: null,
    resetsPreparationNumbers: false,
  };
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
  if (competition.competitionId !== null && competition.phase === 'FINISHED') return NONE;
  if (!permissionOf(action, membershipState, competition).allowed) {
    const retry =
      action !== 'nextStage' &&
      competition.phase === 'ACTIVE' &&
      !competition.athleteTargetControlLoaded &&
      !competition.athleteTargetControlPending;
    return retry ? { kind: 'retryTargetControl' } : NONE;
  }
  if (action === 'nextStage') return nextStageCommand(competition);
  if (athleteControl(competition)) {
    return { kind: 'selectTargetMode', mode: action === 'sighting' ? 'SIGHTING' : 'MATCH' };
  }
  return action === 'sighting' ? preparationCommand(competition, session) : matchCommand(competition, session);
}
