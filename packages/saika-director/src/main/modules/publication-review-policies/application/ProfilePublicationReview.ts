// SPDX-License-Identifier: Apache-2.0
import type { Event } from '@/main/modules/championship';
import type { EventEvidenceOriginal, IEventEvidenceOriginals } from '@/main/modules/evidence-files';
import type { ResultScope } from '@/shared/ipc/contracts';

import { ProfilePublicationReviewDocumentSchema } from '../domain/ProfilePublicationReviewDocument';
import type { ProfileReviewFiles } from './EventProfileReviewRules';
import type { ProfileReviewResult } from './PublicationReviewPolicyService';

/** The latest closing, reopening or voiding entry of a target-examination case. */
export interface IProfileReviewCaseClosures {
  latestClosure(caseId: string): { readonly id: string; readonly kind: string } | undefined;
}

/** Reads a filed jurisdictional decision and its supporting originals for post-event publication. */
export class ProfilePublicationReview implements ProfileReviewFiles {
  constructor(
    private readonly originals: IEventEvidenceOriginals,
    private readonly cases: IProfileReviewCaseClosures,
    private readonly version: string,
  ) {}

  inspect(event: Event, scope: ResultScope, fileId: string): ProfileReviewResult {
    const file = this.originals.find(event.id.value, fileId);
    const content = file ? this.custodyContent(file) : null;
    if (!file || !content)
      return { issue: 'The profile review file is missing from this event or differs from its custody record.' };
    const closure = this.cases.latestClosure(file.caseId);
    if (closure?.kind !== 'CLOSED') return { issue: 'The profile review case must be closed.' };
    let document: unknown;
    try {
      document = JSON.parse(content.toString('utf8'));
    } catch {
      return { issue: 'The profile review file is not a JSON document.' };
    }
    const parsed = ProfilePublicationReviewDocumentSchema.safeParse(document);
    if (!parsed.success)
      return {
        issue:
          'The external decision must identify the equipment and confirm the software edition, event rules, equipment and input precision.',
      };
    const report = parsed.data;
    if (
      report.championshipId !== event.championshipId.value ||
      report.eventId !== event.id.value ||
      report.resultScope !== scope ||
      report.eventCode !== event.eventType.value ||
      report.directorVersion !== this.version ||
      report.rulePackFingerprint !== event.rulePackIdentity?.fingerprint.value
    )
      return { issue: 'The decision covers another event, result scope, software edition or Rule Pack.' };

    const originals = new Set([
      report.decisionOriginalSha256,
      ...Object.values(report.findings).map((x) => x.originalSha256),
    ]);
    for (const sha256 of originals) {
      const original = sha256 === file.sha256 ? undefined : this.originals.findInCase(file.caseId, sha256);
      if (!original || !this.custodyContent(original))
        return {
          issue:
            'An original cited by the external decision is absent from its case or differs from its recorded SHA-256.',
        };
    }
    return { closureId: closure.id };
  }

  /** The original's bytes when they are stored and match its custody record. */
  private custodyContent(original: EventEvidenceOriginal): Buffer | null {
    try {
      return this.originals.content(original);
    } catch {
      return null;
    }
  }
}
