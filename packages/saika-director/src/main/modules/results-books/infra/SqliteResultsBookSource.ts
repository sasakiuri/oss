import type { EventResultSubject, IEventResultRows } from '@/main/modules/results';
import type { ResultScope } from '@/shared/ipc/contracts';
import type Database from 'better-sqlite3';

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

interface EventRow {
  id: string;
  name: string;
  event_type: string;
  round: string;
  sort_order: number;
  rule_pack_id: string | null;
  rule_pack_fingerprint_sha256: string | null;
}

interface ParticipantRow {
  id: string;
  event_id: string;
  player_name: string;
  family_name: string | null;
  start_number: string | null;
  issf_id: string | null;
  nation_code: string | null;
  gender: string;
  entry_status: string;
}

/** SQLite metadata adapter; score and rank data arrive through a replaceable projection port. */
export class SqliteResultsBookSource implements IResultsBookSource {
  constructor(
    private readonly db: Database.Database,
    private readonly resultRows: Pick<IEventResultRows, 'scopes' | 'subjects'>,
    private readonly snapshots: IResultsBookResultSnapshotSource,
    private readonly additionalRecordCandidates: readonly IResultsBookRecordCandidateSource[] = [],
  ) {}

  build(
    championshipId: string,
    officials: readonly ChampionshipOfficialEntry[],
    claims: readonly RecordClaim[],
  ): ResultsBookBuildResult {
    const championship = this.db
      .prepare('SELECT id, name, date, venue FROM championships WHERE id = ?')
      .get(championshipId) as Record<string, unknown> | undefined;
    if (!championship) throw new Error(`Championship ${championshipId} not found`);
    const events = this.events(championshipId);
    const participants = this.db
      .prepare(
        `SELECT p.* FROM participants p JOIN events e ON e.id = p.event_id
         WHERE e.championship_id = ? ORDER BY e.sort_order, p.sort_order, p.id`,
      )
      .all(championshipId) as ParticipantRow[];
    const schedule = this.schedule(events);
    const projections = events.map((event) => this.eventProjection(event));
    return composeResultsBook({
      championship,
      participants: participants.map((participant) => ({
        playerName: participant.player_name,
        familyName: participant.family_name,
        startNumber: participant.start_number,
        issfId: participant.issf_id,
        nationCode: participant.nation_code,
      })),
      schedule,
      projections,
      officials,
      claims,
      currentRecordResults: claims.length === 0 ? [] : this.eligibleRecordResults(championshipId),
    });
  }

  eligibleRecordResults(championshipId: string): readonly EligibleRecordResult[] {
    const events = this.events(championshipId);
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

  private events(championshipId: string): EventRow[] {
    return this.db
      .prepare(
        'SELECT id, name, event_type, round, sort_order, rule_pack_id, rule_pack_fingerprint_sha256 FROM events WHERE championship_id = ? ORDER BY sort_order, id',
      )
      .all(championshipId) as EventRow[];
  }

  private schedule(events: readonly EventRow[]) {
    return events.map((event) => {
      const row = this.db
        .prepare(
          `SELECT scheduled_start_at FROM start_list_versions WHERE event_id = ?
           ORDER BY version_number DESC, rowid DESC LIMIT 1`,
        )
        .get(event.id) as { scheduled_start_at: string } | undefined;
      return {
        eventId: event.id,
        eventName: event.name,
        eventType: event.event_type,
        scheduledStartAt: row?.scheduled_start_at ?? null,
      };
    });
  }

  private eventProjection(event: EventRow): ResultsBookEventProjection {
    const scope = this.eventResultScope(event);
    try {
      const snapshot = this.snapshots.load(event.id, scope);
      const metadata = this.resultMetadata(event.id, scope);
      return {
        eventId: event.id,
        eventName: event.name,
        eventType: event.event_type,
        scope,
        rulePackId: event.rule_pack_id,
        rulePackFingerprint: event.rule_pack_fingerprint_sha256,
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
        eventType: event.event_type,
        scope,
        snapshotRevision: null,
        officialPublicationRevision: null,
        publicationCurrent: false,
        projectionIssue: error instanceof Error ? error.message : String(error),
        results: [],
      };
    }
  }

  private eventResultScope(event: EventRow): ResultScope {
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
