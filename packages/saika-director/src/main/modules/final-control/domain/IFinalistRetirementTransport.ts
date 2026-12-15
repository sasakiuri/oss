import { defineCommand } from '@/main/shared-infra/cqrs/CommandBus';

/** The Lane a Final checkpoint decision stops, with the rank and shot the decision recorded. */
export interface RetireFinalistTransportInput {
  readonly competitionId: string;
  readonly laneId: string;
  readonly checkpointId: string;
  readonly rank: number;
  readonly afterShot: number;
}

export interface FinalistRetirementResult {
  readonly commandId: string;
  readonly lanes: readonly {
    readonly laneId: string;
    readonly status: 'done' | 'error' | 'timeout';
    readonly error?: { readonly code: string; readonly message: string };
  }[];
}

export interface IFinalistRetirementTransport {
  retire(input: RetireFinalistTransportInput): Promise<FinalistRetirementResult>;
}

/** Retires one finalist Lane; individual and Mixed Team Final control both send it. */
export const RetireFinalistTransportToken = defineCommand<RetireFinalistTransportInput, FinalistRetirementResult>(
  'mqtt.retireFinalist',
);
