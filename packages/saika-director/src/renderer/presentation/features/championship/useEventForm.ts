import { useEffect, useState } from 'react';

import { championshipService } from '@/renderer/services';
import type { EventType } from '@/shared/constants/competition';
import type { CompetitionTypeDto, EventDto } from '@/shared/ipc/contracts';

/**
 * The draft of the event form and the competition types it offers. The types are read when the form opens; a new
 * event takes the first type. A failed read offers no type.
 */
export function useEventForm(event: EventDto | undefined) {
  const [competitionTypes, setCompetitionTypes] = useState<CompetitionTypeDto[]>([]);
  const [name, setName] = useState(event?.name ?? '');
  const [eventType, setEventType] = useState<EventType>(event?.eventType ?? '');

  useEffect(() => {
    championshipService.getCompetitionTypes().then((res) => {
      if (res.success) {
        setCompetitionTypes(res.data.types);
        // Set default eventType to first available type if not editing
        const firstType = res.data.types[0];
        if (!event && firstType) {
          setEventType(firstType.id);
        }
      }
    });
  }, [event]);

  return { competitionTypes, name, setName, eventType, setEventType };
}
