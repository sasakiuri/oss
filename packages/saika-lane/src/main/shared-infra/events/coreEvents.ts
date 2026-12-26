// SPDX-License-Identifier: Apache-2.0
/**
 * Domain event interfaces registered in EventRegistry.
 */

import type { CompetitionCuePayload } from '@sasakiuri/saika-protocol/CompetitionCue';

import type { RoundConfig } from '@/main/modules/competition/domain/CompetitionTypeDefinition';
import type { Phase } from '@/main/modules/competition/domain/Phase';
import type { QualificationRecoveryRunRecord } from '@/main/modules/qualification-recovery/domain/QualificationRecoveryRun';
import type { Discipline } from '@/main/modules/session/domain/Discipline';
import type { Mode } from '@/main/modules/session/domain/Mode';
import type { Shot } from '@/main/modules/session/domain/Shot';
import type { ShotAcquisitionContext } from '@/main/modules/session/domain/ShotAcquisitionContext';
import type { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import type { TimedTargetState } from '@/main/modules/timed-target';
import type { CompetitionStateDto, LaneSafetyStateDto } from '@/shared/ipc/contracts';
import { type LaneInterruptionStatus } from '@/shared/types/LaneInterruptionStatus';

import type { DomainEvent } from './EventBus';

export interface SessionStartedEvent extends DomainEvent {
  readonly type: 'SessionStarted';
  readonly discipline: Discipline;
}

export interface ShotRecordedEvent extends DomainEvent {
  readonly type: 'ShotRecorded';
  readonly shot: Shot;
  readonly reportedMode?: 'SIGHTING' | 'MATCH';
  readonly scoringMode: 'RING' | 'DECIMAL';
  readonly rawScore?: number; // Only when RING mode and flooring occurs
  readonly acquisitionContext?: ShotAcquisitionContext;
}

export interface PositionExtraNullifiedEvent extends DomainEvent {
  readonly type: 'PositionExtraNullified';
  readonly competitionId: string;
  readonly resetError?: string;
}

export interface ShotRecordingFailedEvent extends DomainEvent {
  readonly type: 'ShotRecordingFailed';
  readonly message: string;
}

export interface ModeSwitchedEvent extends DomainEvent {
  readonly type: 'ModeSwitched';
  readonly previousMode: Mode;
  readonly newMode: Mode;
}

export interface ShotHistoryRevisedEvent extends DomainEvent {
  readonly type: 'ShotHistoryRevised';
  readonly shotIds: readonly string[];
}

export interface SessionResetEvent extends DomainEvent {
  readonly type: 'SessionReset';
}

export interface ConnectionEstablishedEvent extends DomainEvent {
  readonly type: 'ConnectionEstablished';
  readonly manufacturer: TargetManufacturer;
  readonly portPath: string;
  readonly deviceId: string | null;
}

export interface ConnectionLostEvent extends DomainEvent {
  readonly type: 'ConnectionLost';
  readonly reason: string;
}

// ── Competition Events ──

export interface CompetitionStartedEvent extends DomainEvent {
  readonly type: 'CompetitionStarted';
  readonly competitionTypeId: string;
  readonly sessionId: string;
  readonly config: RoundConfig;
}

export interface PhaseChangedEvent extends DomainEvent {
  readonly type: 'PhaseChanged';
  readonly previousPhase: Phase;
  readonly newPhase: Phase;
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly stageName: string;
  readonly scored: boolean;
  readonly targetProfileId?: string;
  readonly scoringGaugeProfileId?: string;
}

export interface TimerTickEvent extends DomainEvent {
  readonly type: 'TimerTick';
  readonly remainingSeconds: number;
  readonly totalSeconds: number;
  readonly formattedRemaining: string;
}

export interface TimerExpiredEvent extends DomainEvent {
  readonly type: 'TimerExpired';
  readonly stageIndex: number;
}

export interface SeriesCompletedEvent extends DomainEvent {
  readonly type: 'SeriesCompleted';
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly shotCount: number;
}

/** A persisted athlete choice sent through the existing device mode path. */
export interface AthleteTargetModeChangedEvent extends DomainEvent {
  readonly type: 'AthleteTargetModeChanged';
  readonly newMode: Mode;
}

/** Persisted shot-count progress before a series reaches completion. */
export interface CompetitionProgressChangedEvent extends DomainEvent {
  readonly type: 'CompetitionProgressChanged';
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly shotCount: number;
}

export interface StageAdvancedEvent extends DomainEvent {
  readonly type: 'StageAdvanced';
  readonly previousStageIndex: number;
  readonly newStageIndex: number;
  readonly stageName: string;
  readonly scored: boolean;
}

export interface CompetitionFinishedEvent extends DomainEvent {
  readonly type: 'CompetitionFinished';
  readonly sessionId: string;
}

/** The competition state the Lane screen shows, read after a change of it. */
export interface CompetitionStateChangedEvent extends DomainEvent {
  readonly type: 'CompetitionStateChanged';
  readonly state: CompetitionStateDto;
}

export interface CompetitionStateUnavailableEvent extends DomainEvent {
  readonly type: 'CompetitionStateUnavailable';
  readonly competitionId: string | null;
  readonly activeSessionId: string | null;
}

export interface CompetitionInterruptionChangedEvent extends DomainEvent {
  readonly type: 'CompetitionInterruptionChanged';
  readonly interruptionId: string;
  readonly status: LaneInterruptionStatus;
  readonly remainingSeconds: number;
  readonly unlimitedSightingShots: boolean;
  remainingTimeVerified?: boolean;
}

export interface SafetyStopChangedEvent extends DomainEvent {
  readonly type: 'SafetyStopChanged';
  /** The latch as `currentLaneSafetyState` reports it after the change. */
  readonly state: LaneSafetyStateDto;
}

export interface ShotObservationRoutedEvent extends DomainEvent {
  readonly type: 'ShotObservationRouted';
  readonly evidenceId: string;
}

export interface TimedTargetSequenceChangedEvent extends DomainEvent {
  readonly type: 'TimedTargetSequenceChanged';
  readonly state: TimedTargetState;
}

export interface QualificationRecoveryChangedEvent extends DomainEvent {
  readonly type: 'QualificationRecoveryChanged';
  readonly state: QualificationRecoveryRunRecord;
}

// ── MQTT Events ──

export interface DirectorMembershipChangedEvent extends DomainEvent {
  readonly type: 'DirectorMembershipChanged';
  readonly competitionId: string | null;
  readonly revision: number;
}

export interface MqttConnectedEvent extends DomainEvent {
  readonly type: 'MqttConnected';
  readonly error?: string;
  readonly brokerUrl: string;
  readonly laneId: string;
}

export interface MqttDisconnectedEvent extends DomainEvent {
  readonly type: 'MqttDisconnected';
  readonly reason?: string;
}

export interface CompetitionCueChangedEvent extends DomainEvent {
  readonly type: 'CompetitionCueChanged';
  readonly cue: CompetitionCuePayload | null;
}

declare module './EventBus' {
  interface EventRegistry {
    SessionStarted: SessionStartedEvent;
    ShotRecorded: ShotRecordedEvent;
    PositionExtraNullified: PositionExtraNullifiedEvent;
    ShotRecordingFailed: ShotRecordingFailedEvent;
    ModeSwitched: ModeSwitchedEvent;
    AthleteTargetModeChanged: AthleteTargetModeChangedEvent;
    SessionReset: SessionResetEvent;
    ShotHistoryRevised: ShotHistoryRevisedEvent;
    ConnectionEstablished: ConnectionEstablishedEvent;
    ConnectionLost: ConnectionLostEvent;
    CompetitionStarted: CompetitionStartedEvent;
    PhaseChanged: PhaseChangedEvent;
    TimerTick: TimerTickEvent;
    TimerExpired: TimerExpiredEvent;
    SeriesCompleted: SeriesCompletedEvent;
    CompetitionProgressChanged: CompetitionProgressChangedEvent;
    StageAdvanced: StageAdvancedEvent;
    CompetitionFinished: CompetitionFinishedEvent;
    CompetitionInterruptionChanged: CompetitionInterruptionChangedEvent;
    CompetitionStateChanged: CompetitionStateChangedEvent;
    CompetitionStateUnavailable: CompetitionStateUnavailableEvent;
    SafetyStopChanged: SafetyStopChangedEvent;
    ShotObservationRouted: ShotObservationRoutedEvent;
    TimedTargetSequenceChanged: TimedTargetSequenceChangedEvent;
    QualificationRecoveryChanged: QualificationRecoveryChangedEvent;
    DirectorMembershipChanged: DirectorMembershipChangedEvent;
    MqttConnected: MqttConnectedEvent;
    MqttDisconnected: MqttDisconnectedEvent;
    CompetitionCueChanged: CompetitionCueChangedEvent;
  }
}
