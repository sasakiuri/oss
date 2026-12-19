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
  ResultsBookResultSnapshot,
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
    private readonly additionalRecordCandidates: readonly IResultsBookRecordCandidateSource[],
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
    const results = this.eventResults(events);
    const projections = results.map((event) => this.eventProjection(event));
    return composeResultsBook({
      championship,
      participants,
      schedule,
      projections,
      officials,
      claims,
      currentRecordResults: claims.length === 0 ? [] : this.recordCandidates(results),
    });
  }

  eligibleRecordResults(championshipId: string): readonly EligibleRecordResult[] {
    return this.recordCandidates(this.eventResults(this.championships.events(championshipId)));
  }

  private eventResults(events: readonly EventRecord[]) {
    return events.map((event) => new BookEventResults(event, this.resultRows, this.snapshots));
  }

  private recordCandidates(results: readonly BookEventResults[]) {
    const projected = results.flatMap((input) =>
      input.scopes.flatMap((resultScope) => {
        const { event } = input;
        const { snapshot } = input.load(resultScope);
        if (!snapshot?.officialCurrent) return [];
        const metadata = input.metadata(resultScope);
        return snapshot.results
          .filter((result) => result.rank > 0 && result.classificationCode === null)
          .map((result) => {
            const subject = resultView(result, metadata.get(result.resultId));
            return {
              eventId: event.id,
              eventName: event.name,
              resultScope,
              resultId: result.resultId,
              subjectKind: subject.subjectKind,
              subjectId: subject.participantId,
              subjectName: subject.name,
              nationCode: subject.nationCode,
              entryStatus: subject.entryStatus,
              scoreX10: Math.round(result.totalScore * 10),
              snapshotRevision: snapshot.snapshotRevision,
            } satisfies EligibleRecordResult;
          });
      }),
    );
    const additional = this.additionalRecordCandidates.flatMap((source) =>
      results.flatMap((input) => {
        const { snapshot } = input.load('QUALIFICATION');
        return snapshot?.officialCurrent ? source.eligibleRecordResults(input.event, snapshot.snapshotRevision) : [];
      }),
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

  private eventProjection(input: BookEventResults): ResultsBookEventProjection {
    const { event } = input;
    const scope =
      event.round.toUpperCase().includes('FINAL') || input.scopes.includes('FINAL') ? 'FINAL' : 'QUALIFICATION';
    try {
      const loaded = input.load(scope);
      if (!loaded.snapshot) throw loaded.error;
      const { snapshot } = loaded;
      const metadata = input.metadata(scope);
      return {
        eventId: event.id,
        eventName: event.name,
        eventType: event.eventType,
        scope,
        rulePackId: event.rulePackId,
        rulePackFingerprint: event.rulePackFingerprint,
        snapshotRevision: snapshot.snapshotRevision,
        officialPublicationRevision: snapshot.officialPublicationRevision,
        publicationCurrent: snapshot.officialCurrent,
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
}

type LoadedList = { snapshot: ResultsBookResultSnapshot } | { snapshot: null; error: unknown };

/** Scoped to one book or claim lookup. The book reports a failed list and candidates skip it. */
class BookEventResults {
  private readonly lists = new Map<ResultScope, LoadedList>();
  private readonly subjects = new Map<ResultScope, Map<string, EventResultSubject>>();
  private filed?: ResultScope[];
  constructor(
    readonly event: EventRecord,
    private readonly rows: Pick<IEventResultRows, 'scopes' | 'subjects'>,
    private readonly snapshots: IResultsBookResultSnapshotSource,
  ) {}
  get scopes() {
    return (this.filed ??= this.rows.scopes(this.event.id));
  }
  load(scope: ResultScope): LoadedList {
    const existing = this.lists.get(scope);
    if (existing) return existing;
    let loaded: LoadedList;
    try {
      loaded = { snapshot: this.snapshots.load(this.event.id, scope) };
    } catch (error) {
      loaded = { snapshot: null, error };
    }
    this.lists.set(scope, loaded);
    return loaded;
  }
  metadata(scope: ResultScope) {
    const existing = this.subjects.get(scope);
    if (existing) return existing;
    const subjects = new Map(this.rows.subjects(this.event.id, scope).map((row) => [row.resultId, row]));
    this.subjects.set(scope, subjects);
    return subjects;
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
