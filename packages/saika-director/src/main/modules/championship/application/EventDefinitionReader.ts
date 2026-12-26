// SPDX-License-Identifier: Apache-2.0
import type { CompetitionTypeDefinition, CompetitionTypeRegistry } from '@/shared/competitionTypes';

import type { IEventRepository } from '../domain/IEventRepository';

/** Reads the competition definition an event is configured with. */
export interface IEventDefinitionReader {
  /** The event's competition definition, or null when the event does not exist. */
  find(eventId: string): CompetitionTypeDefinition | null;
  /** The event's competition definition; an unknown event is an error. */
  get(eventId: string): CompetitionTypeDefinition;
}

/** Reads the event as the championship stores it, with the same checks as every other event read. */
export class EventDefinitionReader implements IEventDefinitionReader {
  constructor(
    private readonly events: Pick<IEventRepository, 'findById'>,
    private readonly competitionTypes: CompetitionTypeRegistry,
  ) {}

  find(eventId: string): CompetitionTypeDefinition | null {
    const event = this.events.findById(eventId);
    return event ? this.competitionTypes.get(event.eventType.value) : null;
  }

  get(eventId: string): CompetitionTypeDefinition {
    const definition = this.find(eventId);
    if (!definition) throw new Error(`Event ${eventId} not found`);
    return definition;
  }
}
