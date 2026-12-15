// SPDX-License-Identifier: MIT
import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { TeamRosterRequestService } from '@/main/modules/adjudication-cases/application/TeamRosterRequestService';
import { SqliteTeamRosterRequestRepository } from '@/main/modules/adjudication-cases/infra/SqliteTeamRosterRequestRepository';
import { SqliteEventRepository } from '@/main/modules/championship/infra/SqliteEventRepository';
import { SqliteParticipantRepository } from '@/main/modules/championship/infra/SqliteParticipantRepository';
import { SqliteFiledTeamEntries } from '@/main/modules/team-results/infra/SqliteFiledTeamEntries';
import { AdjudicationCaseService } from '@/main/modules/adjudication-cases/application/AdjudicationCaseService';
import { SqliteAdjudicationCaseRepository } from '@/main/modules/adjudication-cases/infra/SqliteAdjudicationCaseRepository';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import { registerBuiltinCompetitionTypes } from '@/shared/competitionTypes/registerBuiltinCompetitionTypes';
import { migratedDatabase, seedChampionship, seedEvent, seedParticipant } from '../../../../../helpers/database';

it('files the reviewed version in one case, retaining its evidence when the roster changes again', () => {
  const db = migratedDatabase();
  try {
    db.pragma('foreign_keys=ON');
    const eventId = randomUUID(),
      teamId = 'Blue',
      target = { eventId, teamId };
    seedChampionship(db, { id: 'meet', name: 'Test', date: '2026-12-02', venue: 'Office' });
    seedEvent(db, {
      id: eventId,
      championship_id: 'meet',
      event_type: 'AR60',
      name: 'Filed archive',
      round: 'Qualification',
    });
    for (const id of ['filed', 'pending', 'replacement'])
      seedParticipant(db, { id, event_id: eventId, player_name: id, team_id: id === 'replacement' ? null : teamId });
    const registry = new CompetitionTypeRegistry();
    registerBuiltinCompetitionTypes(registry);
    const repo = new TeamRosterRequestService(
      new SqliteTeamRosterRequestRepository(db),
      new SqliteAdjudicationCaseRepository(db),
      new SqliteParticipantRepository(db),
      new SqliteFiledTeamEntries(db),
      new SqliteEventRepository(db, registry),
    );
    expect(() => repo.preview(target)).toThrow('filed team roster');
    db.prepare(
      "INSERT INTO results(id,event_id,participant_id,player_name,relay_number,total_score,shots_detail) VALUES('source',?,'filed','Filed',1,10,'[10]')",
    ).run(eventId);
    expect(() => repo.preview(target)).toThrow('no team composition changes');
    db.prepare("UPDATE participants SET team_id=NULL WHERE id='pending'").run();
    const old = repo.preview(target);
    const app = {
      ...target,
      id: randomUUID(),
      expectedDigest: old.digest,
      applicant: 'Team contact',
      receivedBy: 'Records clerk',
      reason: 'Nomination amendment',
      receivedAt: '2026-12-02T08:00:00Z',
      deadlineAt: null,
      authorityReference: null,
      ruleReference: null,
    };
    db.prepare("UPDATE participants SET team_id=? WHERE id='replacement'").run(teamId);
    expect(() => repo.file(app)).toThrow('changed');
    expect(db.prepare('SELECT count(*) FROM adjudication_cases').pluck().get()).toBe(0);
    const request = { ...app, expectedDigest: repo.preview(target).digest };
    const saved = repo.file(request);
    expect(saved.basis.filed.map((r) => r.participantId)).toEqual(['filed', 'pending']);
    expect(saved.basis.proposed.map((r) => r.participantId)).toEqual(['filed', 'replacement']);
    expect(saved.basis.resultSources).toEqual([{ participantId: 'filed', resultId: 'source', filedTeamId: teamId }]);
    db.prepare("UPDATE participants SET entry_status='OOC' WHERE id='replacement'").run();
    const original = repo.filedDocument(request.id);
    expect(JSON.parse(original.content.toString())).toEqual({
      format: 'saika-team-roster-request',
      version: 1,
      receipt: saved,
    });
    expect(original.digest).toBe('sha256:' + createHash('sha256').update(original.content).digest('hex'));
    expect(() => repo.filedDocument(randomUUID())).toThrow('No filed roster request');
    const service = new AdjudicationCaseService(new SqliteAdjudicationCaseRepository(db), repo);
    const note = { caseId: request.id, officialName: 'Clerk', statement: 'Filed for review' };
    for (const type of ['RESOLVED', 'CLOSED', 'VOID'] as const) {
      expect(() => service.appendEntry({ ...note, type, ruleReference: 'Submitted reference' })).toThrow(
        'verified disposition',
      );
    }
    expect(service.appendEntry({ ...note, type: 'NOTE' }).status).toBe('OPEN');
    expect(service.appendEntry({ ...note, type: 'REFERRED' }).status).toBe('REFERRED');
    expect(repo.filedDocument(request.id)).toEqual(original);
    expect(repo.preview(target).digest).not.toBe(request.expectedDigest);
    expect(repo.file(request)).toEqual(saved);
    expect(repo.findByCaseIds([request.id]).get(request.id)).toEqual(saved);
    expect(() => repo.file({ ...request, reason: 'Another request' })).toThrow('different roster request');
    expect(db.prepare('SELECT count(*) FROM adjudication_cases').pluck().get()).toBe(1);
    expect(db.prepare('SELECT max(revision) FROM team_composition_versions').pluck().get()).toBe(1);
    expect(() => db.prepare('DELETE FROM team_roster_requests').run()).toThrow('immutable');
    const ruling = {
      workspaceId: randomUUID(),
      meetId: 'meet',
      requestId: request.id,
      eventId,
      teamId,
      caseId: randomUUID(),
      decisionId: randomUUID(),
      decisionDigest: 'sha256:' + 'a'.repeat(64),
      decisionRevision: '1',
      documentDigest: original.digest,
      baseRevision: '1',
      resultingRevision: '2',
      state: 'CURRENT' as const,
      disposition: 'APPROVE_PROSPECTIVE_CHANGE' as const,
      recordedAt: '2026-12-02T10:00:00.000Z',
    };
    expect(() => repo.fileRuling({ ...ruling, documentDigest: 'sha256:' + '0'.repeat(64) })).toThrow('document');
    expect(() => repo.fileRuling({ ...ruling, state: 'REVIEW_REQUIRED' })).toThrow('current');
    expect(() => repo.fileRuling({ ...ruling, meetId: 'other' })).toThrow('different meet');
    expect(repo.fileRuling(ruling)).toEqual(ruling);
    expect(repo.fileRuling(ruling)).toEqual(ruling);
    expect(() => repo.fileRuling({ ...ruling, decisionId: randomUUID() })).toThrow('different');
    const next = repo.preview(target);
    expect(next.basis).toMatchObject({
      revision: 2,
      source: 'APPROVED_ROSTER',
      filed: saved.basis.proposed,
      resultSources: saved.basis.resultSources,
    });
    expect(repo.filedDocument(request.id)).toEqual(original);
    expect(db.prepare('SELECT max(revision) FROM team_composition_versions').pluck().get()).toBe(1);
  } finally {
    db.close();
  }
});
