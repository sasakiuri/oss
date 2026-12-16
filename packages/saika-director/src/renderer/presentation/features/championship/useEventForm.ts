import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { championshipService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { EventType } from '@/shared/constants/competition';
import type { CompetitionTypeDto, EventDto } from '@/shared/ipc/contracts';

const noTypes: readonly CompetitionTypeDto[] = [];

/**
 * The draft of the event form and the competition types it offers. The types are read when the form opens; a new
 * event takes the first type. A failed read offers no type.
 */
export function useEventForm(event: EventDto | undefined) {
  const [name, setName] = useState(event?.name ?? '');
  const [eventType, setEventType] = useState<EventType>(event?.eventType ?? '');
  const query = useScopedQuery<CompetitionTypeDto[]>(event?.id ?? 'new event', {
    fetch: async () => unwrap(await championshipService.getCompetitionTypes()).types,
    setError: () => undefined,
    // A new event takes the first type.
    onData: (types) => {
      const firstType = types[0];
      if (!event && firstType) setEventType(firstType.id);
    },
  });

  return { competitionTypes: query.data ?? noTypes, name, setName, eventType, setEventType };
}
