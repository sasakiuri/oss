// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { sha256Json } from '@/main/domain/sha256Json';
import type { IParticipantRepository } from '@/main/modules/championship';
import { teamEntryDetailsDiffer, type IFiledTeamEntrySource } from '@/main/modules/team-results';
import type {
  FiledRosterRequest,
  FiledRosterRuling,
  RosterRequestInput,
  TeamRosterBasis,
  TeamRosterTarget,
} from '@/shared/ipc/contracts/teamRosterRequest.schema';
import { AdjudicationCase } from '../domain/AdjudicationCase';
import { SqliteAdjudicationCaseRepository } from './SqliteAdjudicationCaseRepository';

/** Roster change requests of team events; it reads entries and filed rosters on the same database. */
export class SqliteTeamRosterRequests {
  constructor(
    private readonly db: Database.Database,
    private readonly participants: Pick<IParticipantRepository, 'findByEventId'>,
    private readonly filedTeamEntries: Pick<IFiledTeamEntrySource, 'compositions'>,
  ) {}

  preview(target: TeamRosterTarget) {
    return this.db.transaction(() => this.readPreview(target))();
  }

  findByCaseIds(caseIds: readonly string[]): Map<string, FiledRosterRequest> {
    const rows = this.db
      .prepare<[string], { case_id: string; payload_json: string }>(
        'SELECT case_id,payload_json FROM team_roster_requests WHERE case_id IN (SELECT value FROM json_each(?))',
      )
      .all(JSON.stringify(caseIds));
    return new Map(rows.map((row) => [row.case_id, JSON.parse(row.payload_json) as FiledRosterRequest]));
  }

  filedDocument(caseId: string) {
    const receipt = this.findByCaseIds([caseId]).get(caseId);
    if (!receipt) throw new Error('No filed roster request was found for this case.');
    const content = Buffer.from(
      JSON.stringify({ format: 'saika-team-roster-request', version: 1, receipt }, null, 2) + '\n',
      'utf8',
    );
    return {
      eventId: receipt.basis.eventId,
      content,
      digest: 'sha256:' + createHash('sha256').update(content).digest('hex'),
    };
  }

  file(request: RosterRequestInput): FiledRosterRequest {
    return this.db
      .transaction(() => {
        const previous = this.db
          .prepare<[string], { payload_json: string }>('SELECT payload_json FROM team_roster_requests WHERE case_id=?')
          .get(request.id);
        if (previous) {
          const saved: FiledRosterRequest = JSON.parse(previous.payload_json);
          if (sha256Json(saved.request) !== sha256Json(request))
            throw new Error('The case ID is already bound to a different roster request');
          return saved;
        }
        const { basis, digest } = this.readPreview(request);
        if (digest !== request.expectedDigest)
          throw new Error('The roster or its filed results changed. Review the current roster before filing.');
        const entry = AdjudicationCase.create({
          id: request.id,
          scopeType: 'EVENT',
          scopeId: basis.eventId,
          category: 'OTHER',
          subject: `Team roster change · ${basis.teamId} · revision ${basis.revision}`,
          summary: request.reason,
          openedBy: request.receivedBy,
          openedAt: new Date(request.receivedAt),
        });
        new SqliteAdjudicationCaseRepository(this.db).appendCase(entry);
        const saved = { request, basis, recordedAt: entry.createdAt.toISOString() };
        this.db
          .prepare(
            'INSERT INTO team_roster_requests(case_id,event_id,team_id,base_revision,payload_json) VALUES(?,?,?,?,?)',
          )
          .run(entry.id, basis.eventId, basis.teamId, basis.revision, JSON.stringify(saved));
        return saved;
      })
      .immediate();
  }

  fileRuling(ruling: FiledRosterRuling): FiledRosterRuling {
    return this.db
      .transaction(() => {
        const { requestId, eventId, teamId } = ruling;
        const request = this.findByCaseIds([requestId]).get(requestId);
        const { digest } = this.filedDocument(requestId);
        if (
          !request ||
          digest !== ruling.documentDigest ||
          request.basis.eventId !== eventId ||
          request.basis.teamId !== teamId
        )
          throw new Error('The decision identifies a different roster document.');
        if (ruling.state !== 'CURRENT' || ruling.disposition !== 'APPROVE_PROSPECTIVE_CHANGE')
          throw new Error('A current prospective approval is required.');
        const meet = this.db
          .prepare<[string], { championship_id: string }>('SELECT championship_id FROM events WHERE id=?')
          .get(eventId);
        if (meet?.championship_id !== ruling.meetId)
          throw new Error('The approved roster belongs to a different meet.');
        const old = this.db
          .prepare<[string], { ruling_json: string }>(
            'SELECT ruling_json FROM approved_team_rosters WHERE request_id=?',
          )
          .get(requestId);
        if (old) {
          const copy: FiledRosterRuling = JSON.parse(old.ruling_json);
          if (!isDeepStrictEqual(copy, ruling))
            throw new Error('A different ruling is already filed for this request.');
          return copy;
        }
        const version = this.filedVersion({ eventId, teamId });
        const sortIds = (members: TeamRosterBasis['filed']) =>
          [...members].sort((a, b) => a.participantId.localeCompare(b.participantId));
        if (
          !version ||
          (version.workspaceId && version.workspaceId !== ruling.workspaceId) ||
          version.revision !== request.basis.revision ||
          ruling.baseRevision !== String(version.revision) ||
          ruling.resultingRevision !== String(version.revision + 1) ||
          !isDeepStrictEqual(sortIds(version.members), sortIds(request.basis.filed))
        )
          throw new Error('The filed composition differs from the approved base version.');
        this.db
          .prepare(
            'INSERT INTO approved_team_rosters(request_id,event_id,team_id,revision,decision_id,ruling_json) VALUES(?,?,?,?,?,?)',
          )
          .run(requestId, eventId, teamId, version.revision + 1, ruling.decisionId, JSON.stringify(ruling));
        return ruling;
      })
      .immediate();
  }

  private filedVersion({ eventId, teamId }: TeamRosterTarget) {
    const copy = this.db
      .prepare<[string, string], { revision: number; ruling_json: string; payload_json: string }>(
        `
      SELECT a.revision,a.ruling_json,r.payload_json FROM approved_team_rosters a
      JOIN team_roster_requests r ON r.case_id=a.request_id WHERE a.event_id=? AND a.team_id=? ORDER BY a.revision DESC LIMIT 1
    `,
      )
      .get(eventId, teamId);
    if (copy) {
      const request: FiledRosterRequest = JSON.parse(copy.payload_json);
      const ruling: FiledRosterRuling = JSON.parse(copy.ruling_json);
      return {
        revision: copy.revision,
        source: 'APPROVED_ROSTER' as const,
        sourceResultId: null,
        members: request.basis.proposed,
        workspaceId: ruling.workspaceId,
        approval: {
          workspaceId: ruling.workspaceId,
          caseId: ruling.caseId,
          decisionId: ruling.decisionId,
          decisionDigest: ruling.decisionDigest,
          requestId: ruling.requestId,
        },
      };
    }
    const scored = this.filedTeamEntries.compositions(eventId).find((v) => v.teamId === teamId);
    return scored && { ...scored, workspaceId: null, approval: undefined };
  }

  private readPreview({ eventId, teamId }: TeamRosterTarget) {
    const version = this.filedVersion({ eventId, teamId });
    if (!version) throw new Error('A filed team roster is required for this request');
    const sortMembers = (members: TeamRosterBasis['filed']) =>
      members.sort((a, b) => a.participantId.localeCompare(b.participantId));
    const filed = sortMembers(version.members);
    const proposed = sortMembers(
      this.participants
        .findByEventId(eventId)
        .filter((p) => p.officialEntry.teamId === teamId)
        .map((p) => ({
          participantId: p.id.value,
          playerName: p.playerName,
          familyName: p.familyName,
          teamName: p.officialEntry.teamName,
          nationCode: p.officialEntry.nationCode,
          gender: p.officialEntry.gender,
          entryStatus: p.officialEntry.entryStatus,
        })),
    );
    const ids = new Set([...filed, ...proposed].map((member) => member.participantId));
    const resultSources = this.db
      .prepare<[string], TeamRosterBasis['resultSources'][number]>(
        'SELECT participant_id AS participantId,source_result_id AS resultId,team_id AS filedTeamId FROM filed_team_entries WHERE event_id=? ORDER BY participant_id',
      )
      .all(eventId)
      .filter((row) => ids.has(row.participantId));
    const basis: TeamRosterBasis = {
      eventId,
      teamId,
      revision: version.revision,
      source: version.source,
      sourceResultId: version.sourceResultId,
      ...(version.approval && { approval: version.approval }),
      filed,
      proposed,
      resultSources,
    };
    if (
      filed.length === proposed.length &&
      filed.every((member, index) => {
        const current = proposed[index]!;
        return current.participantId === member.participantId && !teamEntryDetailsDiffer(member, current);
      })
    )
      throw new Error('The registration has no team composition changes to file');
    return { basis, digest: sha256Json(basis) };
  }
}
