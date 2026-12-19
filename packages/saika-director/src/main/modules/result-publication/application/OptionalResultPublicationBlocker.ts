import type { ResultPublicationReviewSettingsDto, ResultScope } from '@/shared/ipc/contracts';
import type { IResultPublicationBlocker } from './ResultPublicationPorts';

/** Runtime installation policy is separate from the ledger and its factual review. */
export class OptionalResultPublicationBlocker implements IResultPublicationBlocker {
  constructor(
    private readonly source: IResultPublicationBlocker,
    private readonly requirement: keyof ResultPublicationReviewSettingsDto,
  ) {}
  getIssues(eventId: string, resultScope: ResultScope, settings: ResultPublicationReviewSettingsDto) {
    return settings[this.requirement] ? this.source.getIssues(eventId, resultScope, settings) : [];
  }
}
