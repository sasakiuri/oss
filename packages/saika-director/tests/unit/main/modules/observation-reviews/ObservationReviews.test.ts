import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ObservationReviewService,
  type ReviewSubject,
} from '@/main/modules/observation-reviews/application/ObservationReviewService';
import { SqliteObservationReviewRepository } from '@/main/modules/observation-reviews/infra/SqliteObservationReviewRepository';
import { ObservationReviewPublicationBlocker } from '@/main/modules/observation-reviews/application/ObservationReviewPublicationBlocker';

import { migratedDatabase } from '../../../../helpers/database';

const databases: Database.Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
function fixture() {
  const db = migratedDatabase();
  databases.push(db);
  const subject: ReviewSubject = {
    id: 'observation:evidence',
    competitionId: 'competition',
    laneId: 'lane',
    kind: 'QUARANTINED_TIMING_REVIEW',
    occurredAt: '2026-09-09T00:00:00Z',
    detail: 'Unknown time bounds',
    evidenceReference: 'observation:evidence',
    revision: 'v1',
  };
  const subjects = [subject];
  let correctionIssue: string | null = null;
  const repository = new SqliteObservationReviewRepository(db);
  const source = {
    read: (id: string) => ({ subjects: subjects.filter((item) => item.competitionId === id), pending: [] }),
  };
  const service = new ObservationReviewService(
    source,
    repository,
    { issue: () => correctionIssue },
    (event, scope) => (event === 'event' && scope === 'QUALIFICATION' ? ['competition'] : []),
    () => new Set(),
  );
  const blocker = new ObservationReviewPublicationBlocker(service);
  const request = {
    id: 'review1',
    competitionId: 'competition',
    subjectId: subject.id,
    subjectRevision: 'v1',
    previousReviewId: null,
    action: 'NO_SCORE_CHANGE' as const,
    correctionId: null,
    officialName: 'Jury A',
    statement: 'Independent target record confirms a sighting shot',
  };
  return {
    db,
    subject,
    subjects,
    repository,
    service,
    blocker,
    request,
    changeCorrection: (issue: string) => {
      correctionIssue = issue;
    },
  };
}
describe('Observation reviews', () => {
  it.each(['UNINTERPRETED_ORIGINAL', 'CONFLICTING_ORIGINAL'] as const)(
    'always holds a pending %s even when optional reviews are off',
    (kind) => {
      const f = fixture();
      f.subjects[0] = { ...f.subject, kind };
      const issues = f.blocker.getIssues('event', 'QUALIFICATION', { requireObservationReviews: false });
      expect(issues).toHaveLength(1);
      expect(typeof issues[0] === 'object' && issues[0].blocksPreliminary).toBe(kind === 'UNINTERPRETED_ORIGINAL');
    },
  );

  it('holds previously unregistered evidence, scopes the hold and preserves explicit review history across restart', () => {
    const f = fixture();
    expect(f.blocker.getIssues('event', 'QUALIFICATION')).toHaveLength(1);
    expect(f.blocker.getIssues('event', 'FINAL')).toEqual([]);
    f.service.record(f.request);
    expect(f.blocker.getIssues('event', 'QUALIFICATION')).toEqual([]);
    expect(f.service.record(f.request)[0]!.reviews).toHaveLength(1);
    expect(new SqliteObservationReviewRepository(f.db).list('competition')).toHaveLength(1);
    expect(() => f.db.exec('DELETE FROM observation_reviews')).toThrow(/append-only/);
    expect(() => f.db.exec("UPDATE observation_reviews SET snapshot_json = '{}' ")).toThrow(/append-only/);
    f.service.record({ ...f.request, id: 'review2', previousReviewId: 'review1', action: 'REOPEN' });
    expect(f.blocker.getIssues('event', 'QUALIFICATION')).toHaveLength(1);
    expect(f.service.list('competition')[0]!.reviews).toHaveLength(2);
  });
  it('rejects concurrent decisions, wrong scope, changed evidence and altered retries', () => {
    const f = fixture();
    f.service.record(f.request);
    expect(() => f.service.record({ ...f.request, id: 'stale' })).toThrow(/changed/);
    expect(() => f.service.record({ ...f.request, statement: 'Different' })).toThrow(/different evidence/);
    expect(() => f.service.record({ ...f.request, competitionId: 'other' })).toThrow(/does not belong/);
    f.subjects[0] = { ...f.subject, revision: 'v2' };
    expect(f.blocker.getIssues('event', 'QUALIFICATION')[0]).toMatch(/Evidence changed/);
  });
  it('rechecks correction withdrawal/staleness and supports independent publication policy', async () => {
    const f = fixture();
    f.service.record({ ...f.request, action: 'SCORE_CORRECTION', correctionId: 'correction' });
    expect(f.blocker.getIssues('event', 'QUALIFICATION')).toEqual([]);
    f.changeCorrection('Correction withdrawn');
    expect(f.blocker.getIssues('event', 'QUALIFICATION')[0]).toMatch(/withdrawn/);

    expect(await f.blocker.getIssues('event', 'QUALIFICATION', { requireObservationReviews: false })).toEqual([]);
    expect(f.service.list('competition')[0]!.resolved).toBe(false);
  });
  it('does not let a previous review cover later evidence or require an existing case', () => {
    const f = fixture();
    f.service.record(f.request);
    f.subjects.push({ ...f.subject, id: 'observation:new', evidenceReference: 'observation:new' });
    expect(f.blocker.getIssues('event', 'QUALIFICATION')).toHaveLength(1);
  });
});
