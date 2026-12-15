import { defineCommand } from '@/main/shared-infra/cqrs/CommandBus';

/** One Lane's acknowledgement, failure or timeout of an interruption command. */
export interface InterruptionLaneOutcome {
  readonly laneId: string;
  readonly status: 'done' | 'error' | 'timeout';
  readonly error?: { readonly code: string; readonly message: string };
  readonly data?: Readonly<Record<string, unknown>>;
  readonly acknowledgedAt?: string;
}

export interface InterruptionCommandResult {
  readonly commandId: string;
  readonly action: string;
  readonly success: boolean;
  readonly lanes: readonly InterruptionLaneOutcome[];
}

export interface InterruptionCommandBatchResult {
  readonly commands: readonly InterruptionCommandResult[];
}

/** The STOP, the timer resume with the official's grant, or the MATCH resume a Lane applies. */
export type InterruptionCommand =
  | { readonly operation: 'PAUSE' }
  | { readonly operation: 'MATCH_RESUME' }
  | {
      readonly operation: 'RESUME';
      readonly authorizedRemainingSeconds: number;
      readonly unlimitedSightingShots: boolean;
    };

export type LaneInterruptionCommandInput = InterruptionCommand & {
  readonly competitionId: string;
  readonly laneId: string;
  readonly interruptionId: string;
};

export type RangeInterruptionCommandInput = InterruptionCommand & {
  readonly competitionId: string;
  readonly laneIds: readonly string[];
  readonly interruptionId: string;
};

export interface IRangeInterruptionCommandTransport {
  lane(input: LaneInterruptionCommandInput): Promise<InterruptionCommandResult>;
  range(input: RangeInterruptionCommandInput): Promise<InterruptionCommandBatchResult>;
}

export const LaneInterruptionCommandToken = defineCommand<LaneInterruptionCommandInput, InterruptionCommandResult>(
  'mqtt.laneInterruptionCommand',
);

export const RangeInterruptionCommandToken = defineCommand<
  RangeInterruptionCommandInput,
  InterruptionCommandBatchResult
>('mqtt.rangeInterruptionCommand');
