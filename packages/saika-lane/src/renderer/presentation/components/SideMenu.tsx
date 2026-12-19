// SPDX-License-Identifier: MIT
/** Controls zoom, competition progress, official requests, printing, and settings. */

import { Printer, Settings, TableProperties, Target, ZoomIn } from 'lucide-react';
import React, { useId } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { localProgressButtons } from '../policies/localProgressControls';
import { useCompetitionStore } from '../stores/competitionStore';
import { useDirectorMembershipStore } from '../stores/directorMembershipStore';

import { RangeOfficerMenu } from './RangeOfficerMenu';
import { SideMenuButton } from './SideMenuButton';

export interface SideMenuProps {
  /** Zoom button click callback */
  onZoomClick: () => void;
  /** Preparation button click callback */
  onPreparationClick: () => void;
  /** Match button click callback */
  onMatchClick: () => void;
  /** Next Stage button click callback */
  onNextStageClick: () => void;
  /** Settings button click callback */
  onSettingsClick: () => void;
  /** Print button click callback */
  onPrintClick?: () => void;
  /** Optional CSS class name */
  className?: string;
}

export const SideMenu: React.FC<SideMenuProps> = ({
  onZoomClick,
  onPreparationClick,
  onMatchClick,
  onNextStageClick,
  onSettingsClick,
  onPrintClick,
  className = '',
}) => {
  // Subscribe only to the fields the progress buttons read, not to every timer tick.
  const competition = useCompetitionStore(
    useShallow(
      ({
        competitionId,
        phase,
        scored,
        interruption,
        athleteTargetControl,
        athleteTargetControlPending,
        athleteTargetControlLoaded,
        retryCompetitionId,
      }) => ({
        competitionId,
        phase,
        scored,
        interruption,
        athleteTargetControl,
        athleteTargetControlPending,
        athleteTargetControlLoaded,
        retryCompetitionId,
      }),
    ),
  );
  const membershipState = useDirectorMembershipStore();
  const { sighting, match, nextStage } = localProgressButtons(membershipState, competition);
  const sightingReasonId = useId();
  const matchReasonId = useId();
  const reasonId = useId();

  return (
    <aside
      className={`flex w-20 shrink-0 flex-col border-r border-zinc-700 bg-zinc-800 ${className}`.trim()}
      role="navigation"
      aria-label="Side Menu"
    >
      {nextStage.reason && (
        <span id={reasonId} className="sr-only">
          {nextStage.reason}
        </span>
      )}
      {sighting.reason && (
        <span id={sightingReasonId} className="sr-only">
          {sighting.reason}
        </span>
      )}
      {match.reason && (
        <span id={matchReasonId} className="sr-only">
          {match.reason}
        </span>
      )}
      {/* Top section - Main actions */}
      <div className="flex min-h-0 flex-col">
        <SideMenuButton icon={<ZoomIn size={30} />} label="Zoom" onClick={onZoomClick} />
        <SideMenuButton
          icon={<Target size={30} />}
          label={sighting.label}
          onClick={onPreparationClick}
          onDisabledClick={sighting.retriesWhileDisabled ? onPreparationClick : undefined}
          disabled={!sighting.enabled}
          disabledReason={sighting.reason}
          aria-describedby={sighting.reason ? sightingReasonId : undefined}
          active={sighting.active}
          activeColor="#029863"
        />
        <SideMenuButton
          icon={<Target size={30} />}
          label={match.label}
          onClick={onMatchClick}
          onDisabledClick={match.retriesWhileDisabled ? onMatchClick : undefined}
          disabled={!match.enabled}
          disabledReason={match.reason}
          aria-describedby={match.reason ? matchReasonId : undefined}
          active={match.active}
          activeColor="#E54437"
        />
        <SideMenuButton
          icon={<TableProperties size={30} />}
          label={nextStage.label}
          onClick={onNextStageClick}
          disabled={!nextStage.enabled}
          disabledReason={nextStage.reason}
          aria-describedby={nextStage.reason ? reasonId : undefined}
        />
      </div>

      {/* Spacer */}
      <div className="flex-1" />

      {/* Bottom section - Official requests, printing and settings */}
      <div className="flex min-h-0 flex-col">
        <RangeOfficerMenu />
        <SideMenuButton icon={<Printer size={30} />} label="Print" onClick={onPrintClick} disabled={!onPrintClick} />
        <SideMenuButton icon={<Settings size={30} />} label="Settings" onClick={onSettingsClick} />
      </div>
    </aside>
  );
};
