import type { IOfficialSigningPolicy } from '@/main/modules/official-signing';
import {
  publicationReviewPolicyEntrySchema,
  type PublicationReviewPolicyEntry,
  type PublicationReviewPolicyStatus,
  type SavePublicationReviewPolicy,
  type ResultScope,
} from '@/shared/ipc/contracts';
import type { ResultPublicationReviewSettingsDto } from '@/shared/ipc/contracts';
import { sha256Json } from '@/main/domain/sha256Json';

export type ProfileReviewResult = { closureId: string } | { issue: string };
export interface EventProfileReview {
  required(eventId: string): boolean;
  inspect(eventId: string, scope: ResultScope, fileId: string): ProfileReviewResult;
  certifierAppointment(eventId: string, actorId: string): string | null;
}

export interface IPublicationReviewPolicyRepository {
  find(eventId: string, scope: ResultScope): PublicationReviewPolicyEntry[];
  append(entry: PublicationReviewPolicyEntry, expectedPreviousId: string | null): void;
}

/** Optional event policy; owns neither application defaults nor scoring and publication workflows. */
export class PublicationReviewPolicyService {
  constructor(
    private readonly repository: IPublicationReviewPolicyRepository,
    private readonly readDefaults: () => ResultPublicationReviewSettingsDto,
    private readonly canEdit: (eventId: string, scope: ResultScope) => boolean,
    private readonly signing: IOfficialSigningPolicy,
    private readonly profileReview: EventProfileReview,
    private readonly now: () => Date = () => new Date(),
  ) {}

  effectiveSettings(eventId: string, scope: ResultScope): ResultPublicationReviewSettingsDto {
    return settingsFor(this.repository.find(eventId, scope).at(-1), this.readDefaults());
  }

  get(eventId: string, resultScope: ResultScope): PublicationReviewPolicyStatus {
    const history = this.repository.find(eventId, resultScope);
    const entry = history.at(-1);
    const defaults = { ...this.readDefaults() };
    const effectiveSettings = settingsFor(entry, defaults);
    return {
      eventId,
      resultScope,
      mode: entry?.mode ?? 'INHERIT',
      defaults,
      effectiveSettings,
      revision: sha256Json({
        eventId,
        resultScope,
        entryId: entry?.id ?? null,
        settings: ordered(effectiveSettings),
        // A switch back to shared defaults must use the defaults the operator actually saw.
        defaults: ordered(defaults),
      }),
      ...(this.profileReview.required(eventId) && { requiresProfileReview: true }),
      editable: this.canEdit(eventId, resultScope),
      history,
    };
  }

  /** Legacy events keep their original approval digest until an event policy is explicitly recorded. */
  approvalRevision(eventId: string, scope: ResultScope): string | null {
    const entry = this.repository.find(eventId, scope).at(-1);
    // Following shared defaults preserves their existing live-readiness semantics.
    // Only a deliberate event-policy edit invalidates list approval.
    return entry ? sha256Json({ eventId, scope, entryId: entry.id, settings: ordered(entry.settings) }) : null;
  }

  profileIssue(eventId: string, scope: ResultScope): string | null {
    if (!this.profileReview.required(eventId)) return null;
    const review = this.repository.find(eventId, scope).at(-1)?.profileReview;
    if (!review)
      return 'Reference results only. The event profile has no verified acceptance for this edition, its rules, equipment and input precision.';
    const current = this.profileReview.inspect(eventId, scope, review.fileId);
    if ('issue' in current) return 'Reference results only. ' + current.issue;
    if (current.closureId !== review.closureId)
      return 'Reference results only. The profile review case changed after it was accepted.';
    return null;
  }

  save(input: SavePublicationReviewPolicy): PublicationReviewPolicyStatus {
    const current = this.get(input.eventId, input.resultScope);
    if (!current.editable)
      throw new Error('Event policies cannot change after official publication or Final declaration');
    if (current.revision !== input.expectedRevision)
      throw new Error('The policy or application defaults changed; reload before saving');
    const settings = input.mode === 'PINNED' ? input.settings : current.defaults;
    const previous = current.history.at(-1)?.profileReview;
    let review = previous;
    const signingEvidence = this.signing.authorize({ officialName: input.officialName, requiredRole: 'RTS_JURY' });
    if (input.profileReviewFileId === null) review = undefined;
    else if (input.profileReviewFileId) {
      if (!this.profileReview.required(input.eventId)) throw new Error('The event does not require a profile review');
      const finding = this.profileReview.inspect(input.eventId, input.resultScope, input.profileReviewFileId);
      if ('issue' in finding) throw new Error(finding.issue);
      if (input.profileReviewFileId !== previous?.fileId || finding.closureId !== previous.closureId) {
        if (signingEvidence.method !== 'AUTHENTICATED' || !signingEvidence.actorId)
          throw new Error('Sign in as an RTS Jury official to accept the filed external profile review');
        const appointmentId = this.profileReview.certifierAppointment(input.eventId, signingEvidence.actorId);
        if (!appointmentId)
          throw new Error('A current championship certification appointment is required for this review');
        review = {
          appointmentId,
          fileId: input.profileReviewFileId,
          closureId: finding.closureId,
          recordedBy: signingEvidence.actorId,
        };
      }
    }
    if (
      review === previous &&
      current.history.length &&
      current.mode === input.mode &&
      sha256Json(ordered(settings)) === sha256Json(ordered(current.effectiveSettings))
    )
      throw new Error('The event policy has no changes');
    const entry = publicationReviewPolicyEntrySchema.parse({
      id: crypto.randomUUID(),
      eventId: input.eventId,
      resultScope: input.resultScope,
      mode: input.mode,
      settings,
      reason: input.reason,
      signingEvidence,
      ...(review && { profileReview: review }),
      recordedAt: this.now().toISOString(),
    });
    this.repository.append(entry, current.history.at(-1)?.id ?? null);
    return this.get(input.eventId, input.resultScope);
  }
}

function ordered(value: ResultPublicationReviewSettingsDto) {
  return Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
}

function settingsFor(entry: PublicationReviewPolicyEntry | undefined, defaults: ResultPublicationReviewSettingsDto) {
  return { ...(entry?.mode === 'PINNED' ? entry.settings : defaults) };
}
