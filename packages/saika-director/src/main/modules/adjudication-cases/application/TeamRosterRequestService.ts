// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { sha256Json } from '@/main/domain/sha256Json';
import type { IEventRepository, IParticipantRepository } from '@/main/modules/championship';
import { teamEntryDetailsDiffer, type IFiledTeamEntrySource } from '@/main/modules/team-results';
import {
  isCurrentProspectiveApproval,
  type FiledRosterRequest,
  type FiledRosterRuling,
  type RosterRequestInput,
  type TeamRosterBasis,
  type TeamRosterTarget,
} from '@/shared/ipc/contracts/teamRosterRequest.schema';

import { AdjudicationCase } from '../domain/AdjudicationCase';
import type { IAdjudicationCaseRepository } from '../domain/IAdjudicationCaseRepository';
import type { ITeamRosterRequestRepository } from '../domain/ITeamRosterRequestRepository';

/** The filed team entries of an event: their current compositions and the results the entries came from. */
export interface FiledTeamRosters extends Pick<IFiledTeamEntrySource, 'compositions'> {
  resultSources(eventId: string): TeamRosterBasis['resultSources'];
}

/**
 * Roster change requests of team events. A request is filed as an adjudication case against the filed team
 * composition; a confirmed prospective approval from Saika Node becomes the team's next approved roster.
 */
export class TeamRosterRequestService {
  constructor(
    private readonly requests: ITeamRosterRequestRepository,
    private readonly cases: Pick<IAdjudicationCaseRepository, 'appendCase'>,
    private readonly participants: Pick<IParticipantRepository, 'findByEventId'>,
    private readonly filedTeams: FiledTeamRosters,
    private readonly events: Pick<IEventRepository, 'findById'>,
  ) {}

  preview(target: TeamRosterTarget) {
    return this.requests.read(() => this.readPreview(target));
  }

  findByCaseIds(caseIds: readonly string[]): Map<string, FiledRosterRequest> {
    return this.requests.findByCaseIds(caseIds);
  }

  /** The meet (championship) of an event. */
  meetOf(eventId: string): string | undefined {
    return this.events.findById(eventId)?.championshipId.value;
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
    return this.requests.transaction(() => {
      const saved = this.findByCaseIds([request.id]).get(request.id);
      if (saved) {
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
      this.cases.appendCase(entry);
      const filed = { request, basis, recordedAt: entry.createdAt.toISOString() };
      this.requests.saveRequest(entry.id, filed);
      return filed;
    });
  }

  fileRuling(ruling: FiledRosterRuling): FiledRosterRuling {
    return this.requests.transaction(() => {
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
      if (!isCurrentProspectiveApproval(ruling)) throw new Error('A current prospective approval is required.');
      if (this.meetOf(eventId) !== ruling.meetId) throw new Error('The approved roster belongs to a different meet.');
      const copy = this.requests.findRuling(requestId);
      if (copy) {
        if (!isDeepStrictEqual(copy, ruling)) throw new Error('A different ruling is already filed for this request.');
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
      this.requests.saveRuling(ruling, version.revision + 1);
      return ruling;
    });
  }

  private filedVersion({ eventId, teamId }: TeamRosterTarget) {
    const approved = this.requests.latestApproved(eventId, teamId);
    if (approved) {
      const { revision, request, ruling } = approved;
      return {
        revision,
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
    const scored = this.filedTeams.compositions(eventId).find((v) => v.teamId === teamId);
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
    const resultSources = this.filedTeams.resultSources(eventId).filter((row) => ids.has(row.participantId));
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
