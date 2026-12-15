import { describe, expect, it } from 'vitest';

import { EventDefinitionReader, type Event, type IEventRepository } from '@/main/modules/championship';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';

describe('EventDefinitionReader', () => {
  const registry = new CompetitionTypeRegistry();
  registry.register(BR60S);
  const events: Pick<IEventRepository, 'findById'> = {
    findById: (id) => (id === 'event-1' ? ({ eventType: { value: BR60S.id } } as Event) : null),
  };
  const reader = new EventDefinitionReader(events, registry);

  it('reads the competition definition the stored event is configured with', () => {
    expect(reader.find('event-1')).toBe(registry.get(BR60S.id));
    expect(reader.get('event-1')).toBe(registry.get(BR60S.id));
  });

  it('answers null for an unknown event, or names it when the definition is required', () => {
    expect(reader.find('missing')).toBeNull();
    expect(() => reader.get('missing')).toThrow('Event missing not found');
  });
});
