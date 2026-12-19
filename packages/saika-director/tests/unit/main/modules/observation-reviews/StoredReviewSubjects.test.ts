import type { ICompetitionShotJournal } from '@/main/modules/mqtt';
import { expect, it } from 'vitest';
import type { IFiringWindowJournal, IShotObservationEvidenceJournal } from '@/main/modules/mqtt';
import type { ShotObservationEvidencePayload } from '@sasakiuri/saika-protocol/Shots';
import { StoredReviewSubjects } from '@/main/modules/observation-reviews/application/StoredReviewSubjects';

const noShotReceipts = { findByCompetition: () => [] } as unknown as ICompetitionShotJournal;

it('keeps each unscored outcome separate from detections and excludes recorded shots', () => {
  const evidence = {
    evidenceId: 'e1',
    laneId: 'lane',
    outcome: 'QUARANTINED_TIMING_REVIEW',
    firedAt: '2026-09-09T00:00:00Z',
    competition: { competitionId: 'competition' },
    detail: 'Unknown bounds',
  } as ShotObservationEvidencePayload;
  const observations: IShotObservationEvidenceJournal = {
    append: () => {},
    preservePending() {},
    findPending: () => [],
    findByCompetition: () =>
      [
        evidence,
        { ...evidence, evidenceId: 'recorded', outcome: 'RECORDED' as const },
        { ...evidence, competition: null },
      ].map((item) => ({ evidence: item, observedAt: new Date(), payloadJson: JSON.stringify(item) })),
  };
  const windows = {
    findViolationsByCompetition: () => [
      {
        id: 'window',
        competitionId: 'competition',
        laneId: 'lane',
        kind: 'AFTER_MATCH_STOP',
        ruleReference: '6.11.1.3',
        reviewGuidance: 'Identify the shot',
        firedAt: new Date('2026-09-09T00:00:01Z'),
      },
    ],
  } as unknown as IFiringWindowJournal;
  const source = new StoredReviewSubjects(observations, windows, () => new Map(), noShotReceipts);
  expect(source.read('competition').subjects.map((item) => item.id)).toEqual(['observation:e1', 'window:window']);
  const before = source.read('competition').subjects[0]!.revision;
  evidence.detail = 'Updated evidence';
  expect(source.read('competition').subjects[0]!.revision).not.toBe(before);
});

it('holds completed returns with a missing or unassigned session after a change of entrant', () => {
  const submissions = ['old', 'new', null, 'unassigned'].map((sessionId, index) => {
    const evidence = {
      evidenceId: 'record-' + index,
      competition: { competitionId: 'completed', phase: 'FINISHED' },
      laneId: 'shared',
      outcome: 'RECORDED',
      firedAt: '2026-09-09T00:00:00Z',
      sessionId,
    } as ShotObservationEvidencePayload;
    return { evidence, observedAt: new Date(), payloadJson: JSON.stringify(evidence) };
  });
  const source = new StoredReviewSubjects(
    { append() {}, preservePending() {}, findPending: () => [], findByCompetition: () => submissions },
    { findViolationsByCompetition: () => [] } as unknown as IFiringWindowJournal,
    () =>
      new Map([
        [
          'shared',
          new Map([
            ['old', 'first entrant'],
            ['new', 'second entrant'],
          ]),
        ],
      ]),
    noShotReceipts,
  );
  expect(source.read('completed').subjects.map((subject) => subject.id)).toEqual([
    'observation:record-2',
    'observation:record-3',
  ]);
});
