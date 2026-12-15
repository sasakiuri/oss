import type { DomainEvent } from '@/main/shared-infra/events/EventBus';
import type { LanePhase } from '@/shared/constants/competition';
import type { LaneState } from '@/shared/ipc/contracts';

export interface LaneTimerTick extends DomainEvent {
  type: 'LaneTimerTick';
  laneId: string;
  remainingTime: number;
  phase: LanePhase;
}

export interface LaneTimerExpired extends DomainEvent {
  type: 'LaneTimerExpired';
  laneId: string;
  phase: LanePhase;
}

export interface LaneControlUpdated extends DomainEvent, LaneState {
  type: 'LaneControlUpdated';
  laneId: string;
}

declare module '@/main/shared-infra/events/EventBus' {
  interface EventRegistry {
    LaneTimerTick: LaneTimerTick;
    LaneTimerExpired: LaneTimerExpired;
    LaneControlUpdated: LaneControlUpdated;
  }
}
