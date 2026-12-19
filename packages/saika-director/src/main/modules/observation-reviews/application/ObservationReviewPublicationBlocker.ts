import type { ResultPublicationReviewSettingsDto, ResultScope } from '@/shared/ipc/contracts';
import type { IResultPublicationBlocker } from '@/main/modules/result-publication';
import type { ObservationReviewService } from './ObservationReviewService';

export class ObservationReviewPublicationBlocker implements IResultPublicationBlocker {
  constructor(private readonly reviews: Pick<ObservationReviewService, 'listEvent'>) {}
  getIssues(
    eventId: string,
    scope: ResultScope,
    settings: Pick<ResultPublicationReviewSettingsDto, 'requireObservationReviews'> = {
      requireObservationReviews: true,
    },
  ) {
    const all = settings.requireObservationReviews;
    return this.reviews
      .listEvent(eventId, scope)
      .filter(
        (item) =>
          !item.resolved &&
          (all || item.subject.kind === 'CONFLICTING_ORIGINAL' || item.subject.kind === 'UNINTERPRETED_ORIGINAL'),
      )
      .map((item) => {
        const message = `Lane ${item.subject.laneId}: ${item.subject.kind} (${item.subject.evidenceReference}). ${item.issue}`;
        return item.subject.kind === 'UNINTERPRETED_ORIGINAL' ? { message, blocksPreliminary: true as const } : message;
      });
  }
}
