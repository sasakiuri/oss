import type { IEventDefinitionReader } from '@/main/modules/championship';
import { resultKindOf, type CompetitionTypeDefinition } from '@/shared/competitionTypes';

import { failure, type PublishMqttResultsCommand, type PublishResultsResponse } from './PublishMqttResults';

export interface Filing {
  execute(command: PublishMqttResultsCommand, definition: CompetitionTypeDefinition): Promise<PublishResultsResponse>;
}

export interface ResultFilings {
  readonly qualification: Filing;
  readonly final: Filing;
  readonly mixedTeamFinal: Filing;
}

/**
 * Files a finished competition's Lane snapshots as the results of its event: a Qualification (or another
 * non-Final round), an individual Final or a Mixed Team Final, as `resultKindOf` decides from the event's definition.
 */
export class FileCompetitionResultsHandler {
  constructor(
    private readonly events: Pick<IEventDefinitionReader, 'find'>,
    private readonly filings: ResultFilings,
  ) {}

  execute(command: PublishMqttResultsCommand): Promise<PublishResultsResponse> {
    const definition = this.events.find(command.eventId);
    if (!definition) return Promise.resolve(failure(`Event ${command.eventId} not found`));
    const kind = resultKindOf(definition);
    if (definition.id !== command.competitionTypeId) {
      return Promise.resolve(
        failure(
          kind.scope === 'FINAL'
            ? `Event uses ${definition.id}, but competition uses ${command.competitionTypeId}`
            : `Event ${command.eventId} uses competition type ${definition.id}, but competition ${command.competitionId} uses ${command.competitionTypeId}`,
        ),
      );
    }
    if (new Set(command.lanes.map((lane) => lane.laneId)).size !== command.lanes.length) {
      return Promise.resolve(failure('Relay contains multiple snapshots for the same Lane'));
    }
    const filing =
      kind.scope !== 'FINAL'
        ? this.filings.qualification
        : kind.unit === 'MIXED_TEAM'
          ? this.filings.mixedTeamFinal
          : this.filings.final;
    return filing.execute(command, definition);
  }
}
