// SPDX-License-Identifier: MIT
import type { EventRecord, IChampionshipRecordReader } from '@/main/modules/championship';
import type { EventResultSubject, IEventResultRows } from '@/main/modules/results';
import type { IStartListScheduleReader } from '@/main/modules/start-lists';
import type { ResultScope } from '@/shared/ipc/contracts';

import type {
  ChampionshipOfficialEntry,
  EligibleRecordResult,
  IResultsBookRecordCandidateSource,
  IResultsBookResultSnapshotSource,
  IResultsBookSource,
  RecordClaim,
  ResultsBookBuildResult,
  ResultsBookProjectedResult,
} from '../domain/ResultsBookModels';
import {
  composeResultsBook,
  type ResultsBookEventProjection,
  type ResultsBookResultView,
} from '../domain/composeResultsBook';
import { recordCandidateKey, sameRecordCandidate } from '../domain/ResultsBookPolicy';

/**
 * Collects a championship's Results Book from the modules that own its records: the championship, its events and
 * entries, the Start List schedule and the result rows. Score and rank data arrive through a replaceable projection
 * port.
 */
export class ResultsBookSource implements IResultsBookSource {
  constructor(
    private readonly championships: Pick<IChampionshipRecordReader, 'championship' | 'events' | 'participantEntries'>,
    private readonly startLists: IStartListScheduleReader,
    private readonly resultRows: Pick<IEventResultRows, 'scopes' | 'subjects'>,
    private readonly snapshots: IResultsBookResultSnapshotSource,
    private readonly additionalRecordCandidates: readonly IResultsBookRecordCandidateSource[] = [],
  ) {}

  build(
    championshipId: string,
    officials: readonly ChampionshipOfficialEntry[],
    claims: readonly RecordClaim[],
  ): ResultsBookBuildResult {
    const championship = this.championships.championship(championshipId);
    if (!championship) throw new Error(`Championship ${championshipId} not found`);
    const events = this.championships.events(championshipId);
    const participants = this.championships.participantEntries(championshipId);
    const schedule = this.schedule(events);
    const projections = events.map((event) => this.eventProjection(event));
    return composeResultsBook({
      championship,
      participants,
      schedule,
      projections,
      officials,
      claims,
      currentRecordResults: claims.length === 0 ? [] : this.eligibleRecordResults(championshipId),
    });
  }

  eligibleRecordResults(championshipId: string): readonly EligibleRecordResult[] {
    const events = this.championships.events(championshipId);
    const inputs = events.flatMap((event) =>
      this.resultRows.scopes(event.id).map((resultScope) => ({ event, resultScope })),
    );
    const loaded = inputs.map(({ event, resultScope }) => {
      try {
        return { event, resultScope, snapshot: this.snapshots.load(event.id, resultScope) };
      } catch {
        // A failed event projection must not hide appointments or other record workflows.
        // The same failure is reported as a blocking finding when a book is generated.
        return { event, resultScope, snapshot: null };
      }
    });
    const projected = loaded.flatMap(({ event, resultScope, snapshot }) => {
      if (
        !snapshot ||
        snapshot.publicationIssues.length > 0 ||
        snapshot.officialPublicationRevision !== snapshot.snapshotRevision
      ) {
        return [];
      }
      const metadata = this.resultMetadata(event.id, resultScope);
      return snapshot.results
        .filter((result) => result.rank > 0 && result.classificationCode === null)
        .map((result) => {
          const detail = metadata.get(result.resultId);
          return {
            eventId: event.id,
            eventName: event.name,
            resultScope,
            resultId: result.resultId,
            subjectKind: detail?.subjectKind ?? result.subjectKind,
            subjectId: detail?.subjectId ?? result.participantId,
            subjectName: detail?.officialName ?? result.playerName,
            nationCode: detail?.nationCode ?? null,
            entryStatus: detail?.entryStatus ?? 'COMPETING',
            scoreX10: Math.round(result.totalScore * 10),
            snapshotRevision: snapshot.snapshotRevision,
          } satisfies EligibleRecordResult;
        });
    });
    const additional = this.additionalRecordCandidates.flatMap((source) =>
      source.eligibleRecordResults(championshipId),
    );
    return uniqueRecordCandidates([...projected, ...additional]);
  }

  private schedule(events: readonly EventRecord[]) {
    return events.map((event) => ({
      eventId: event.id,
      eventName: event.name,
      eventType: event.eventType,
      scheduledStartAt: this.startLists.latestScheduledStart(event.id) ?? null,
    }));
  }

  private eventProjection(event: EventRecord): ResultsBookEventProjection {
    const scope = this.eventResultScope(event);
    try {
      const snapshot = this.snapshots.load(event.id, scope);
      const metadata = this.resultMetadata(event.id, scope);
      return {
        eventId: event.id,
        eventName: event.name,
        eventType: event.eventType,
        scope,
        rulePackId: event.rulePackId,
        rulePackFingerprint: event.rulePackFingerprint,
        snapshotRevision: snapshot.snapshotRevision,
        officialPublicationRevision: snapshot.officialPublicationRevision,
        publicationCurrent:
          snapshot.publicationIssues.length === 0 && snapshot.officialPublicationRevision === snapshot.snapshotRevision,
        projectionIssue:
          snapshot.publicationIssues.length > 0
            ? `Official result has current publication blockers: ${snapshot.publicationIssues.join('; ')}`
            : null,
        results: [...snapshot.results]
          .sort(compareProjectedResults)
          .map((result) => resultView(result, metadata.get(result.resultId))),
      };
    } catch (error) {
      return {
        eventId: event.id,
        eventName: event.name,
        eventType: event.eventType,
        scope,
        snapshotRevision: null,
        officialPublicationRevision: null,
        publicationCurrent: false,
        projectionIssue: error instanceof Error ? error.message : String(error),
        results: [],
      };
    }
  }

  private eventResultScope(event: EventRecord): ResultScope {
    return event.round.toUpperCase().includes('FINAL') || this.resultRows.scopes(event.id).includes('FINAL')
      ? 'FINAL'
      : 'QUALIFICATION';
  }

  private resultMetadata(eventId: string, scope: ResultScope): Map<string, EventResultSubject> {
    return new Map(this.resultRows.subjects(eventId, scope).map((row) => [row.resultId, row]));
  }
}

function resultView(
  result: ResultsBookProjectedResult,
  metadata: EventResultSubject | undefined,
): ResultsBookResultView {
  const name = metadata?.officialName ?? result.playerName;
  const familyName = metadata?.officialFamilyName ?? name;
  return {
    rank: result.rank,
    resultId: result.resultId,
    participantId: metadata?.subjectId ?? result.participantId,
    subjectKind: metadata?.subjectKind ?? result.subjectKind,
    name,
    familyName: familyName.toUpperCase(),
    bibNumber: metadata?.startNumber ?? null,
    issfId: metadata?.issfId ?? null,
    nationCode: metadata?.nationCode ?? null,
    entryStatus: metadata?.entryStatus ?? 'COMPETING',
    totalScore: result.totalScore,
    classificationCode: result.classificationCode,
    resultStatus: result.status,
    remarks: metadata?.remarks ?? '',
  };
}

function compareProjectedResults(left: ResultsBookProjectedResult, right: ResultsBookProjectedResult): number {
  const leftRank = left.rank > 0 ? left.rank : Number.MAX_SAFE_INTEGER;
  const rightRank = right.rank > 0 ? right.rank : Number.MAX_SAFE_INTEGER;
  return leftRank - rightRank || left.resultId.localeCompare(right.resultId);
}

function uniqueRecordCandidates(candidates: readonly EligibleRecordResult[]): EligibleRecordResult[] {
  const byKey = new Map<string, EligibleRecordResult>();
  for (const candidate of candidates) {
    const key = recordCandidateKey(candidate);
    const existing = byKey.get(key);
    if (existing && !sameRecordCandidate(existing, candidate)) {
      throw new Error(`Record candidate ${candidate.resultId} has conflicting sources`);
    }
    if (!existing) byKey.set(key, candidate);
  }
  return [...byKey.values()];
}
