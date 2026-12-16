import type { LaneCommandStatus } from '@/shared/laneCommandOutcome';
import { defineCommand } from '@/main/shared-infra/cqrs/CommandBus';
import { defineQuery } from '@/main/shared-infra/cqrs/QueryBus';
import type { FinalOperationScriptStepDto } from '@/shared/ipc/contracts';

/** The RESULTS ARE FINAL declaration a confirmed declaration step asks the result workflow to record. */
export interface FinalResultDeclarationRequest {
  readonly eventId: string;
  readonly finalProtestsResolved: true;
  readonly resultProcessConfirmed: true;
  readonly statement: string;
  readonly officialName: string;
}

/** A confirmed Final script step as the run ledger recorded it, ready for Lane. */
export interface FinalScriptStepTransportInput {
  readonly competitionId: string;
  readonly runId: string;
  readonly confirmationEntryId: string;
  readonly branch: 'MAIN' | 'SHOOT_OFF';
  readonly iteration: number;
  readonly step: FinalOperationScriptStepDto;
  readonly eligibleLaneIds: readonly string[];
  readonly acknowledgedRequirementIds: readonly string[];
  readonly declaration: FinalResultDeclarationRequest | null;
}

export interface FinalScriptStepOutcome {
  readonly success: boolean;
  readonly command: {
    readonly commandId: string;
    readonly lanes: readonly { readonly status: LaneCommandStatus }[];
  } | null;
  readonly statement: string;
}

/** The live MQTT competition a Final run belongs to and carries its steps out on. */
export interface IFinalOperationMqttPorts {
  /** The competition type of the MQTT competition, or null when MQTT does not know the competition. */
  competitionTypeOf(competitionId: string): Promise<string | null>;
  executeStep(input: FinalScriptStepTransportInput): Promise<FinalScriptStepOutcome>;
}

export const FinalCompetitionTypeToken = defineQuery<{ readonly competitionId: string }, string | null>(
  'mqtt.finalCompetitionType',
);

export const ExecuteFinalScriptStepToken = defineCommand<FinalScriptStepTransportInput, FinalScriptStepOutcome>(
  'mqtt.executeFinalScriptStep',
);
