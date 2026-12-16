import type { IEventDefinitionReader } from '@/main/modules/championship';
import { resultKindOf } from '@/shared/competitionTypes';

import { failure, type PublishMqttResultsCommand, type PublishResultsResponse } from './PublishMqttResults';

interface Filing {
  execute(command: PublishMqttResultsCommand): Promise<PublishResultsResponse>;
}

/**
 * Files a finished competition's Lane snapshots as the results of its event: a Qualification (or another
 * non-Final round), an individual Final or a Mixed Team Final, as `resultKindOf` decides from the event's definition.
 */
export class FileCompetitionResultsHandler {
  constructor(
    private readonly events: Pick<IEventDefinitionReader, 'find'>,
    private readonly filings: {
      readonly qualification: Filing;
      readonly final: Filing;
      readonly mixedTeamFinal: Filing;
    },
  ) {}

  execute(command: PublishMqttResultsCommand): Promise<PublishResultsResponse> {
    const definition = this.events.find(command.eventId);
    if (!definition) return Promise.resolve(failure(`Event ${command.eventId} not found`));
    const kind = resultKindOf(definition);
    const filing =
      kind.scope !== 'FINAL'
        ? this.filings.qualification
        : kind.unit === 'MIXED_TEAM'
          ? this.filings.mixedTeamFinal
          : this.filings.final;
    return filing.execute(command);
  }
}
