// SPDX-License-Identifier: Apache-2.0
import type { EventResultLink } from '@/main/modules/results';

import type { Competition } from './VistaSourceModel';

type Participants = readonly { readonly id: string }[];

interface PreviousResults {
  readonly finished: boolean;
  readonly participants: Participants;
  readonly eventRanking: { readonly rows: Participants } | null;
}

interface ResultSource {
  readonly competition: Pick<Competition, 'competitionId' | 'finishedAt'>;
  readonly excludedResultIds?: readonly string[];
}

/** Only the rows this finished subject previously displayed can trigger the archive fallback. */
function lostPublishedResult(previous: PreviousResults | null, linkedParticipants: ReadonlySet<string>): boolean {
  if (!previous?.finished || !previous.eventRanking) return false;
  const published = new Set(previous.eventRanking.rows.map((row) => row.id));
  return previous.participants.some(({ id }) => published.has(id) && !linkedParticipants.has(id));
}

/** Keep the event-wide list separate from the result links acquired by this particular run. */
export function selectVistaResults(
  source: ResultSource,
  participants: Participants,
  eventResults: readonly EventResultLink[],
  previous: PreviousResults | null,
  board: { readonly results: readonly { readonly resultId: string }[] } | null,
) {
  const current = new Set(participants.map(({ id }) => id));
  const excluded = new Set(source.excludedResultIds);
  const linkedResults: EventResultLink[] = [];
  const linkedResultIds = new Set<string>();
  const linkedParticipants = new Set<string>();
  const currentResultIds = new Set<string>();
  let replaced = false;
  for (const link of eventResults) {
    const { id, participantId } = link;
    const present = current.has(participantId);
    if (link.sourceCompetitionId !== source.competition.competitionId) {
      if (present) replaced = true;
      continue;
    }
    if (excluded.has(id)) continue;
    linkedResults.push(link);
    linkedResultIds.add(id);
    linkedParticipants.add(participantId);
    if (present) currentResultIds.add(id);
  }

  // A replacement blocks publication. A missing row only requests the archive if one is available.
  const preferArchive = replaced || lostPublishedResult(previous, linkedParticipants);
  const usePublishedResults = Boolean(
    !replaced && source.competition.finishedAt && board?.results.some((row) => currentResultIds.has(row.resultId)),
  );
  return { linkedResults, linkedResultIds, preferArchive, usePublishedResults };
}
