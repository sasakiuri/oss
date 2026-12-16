import { describe, expect, it, vi } from 'vitest';

import { TargetExaminationService } from '@/main/modules/target-examinations/application/TargetExaminationService';
import { EvidenceHoldCompetitionDataGuard } from '@/main/modules/target-examinations/application/EvidenceHoldCompetitionDataGuard';
import type {
  ITargetExaminationRepository,
  TargetExaminationScope,
} from '@/main/modules/target-examinations/domain/ITargetExaminationRepository';
import type { TargetExaminationCase } from '@/main/modules/target-examinations/domain/TargetExaminationCase';
import type { TargetExaminationEntry } from '@/main/modules/target-examinations/domain/TargetExaminationEntry';
import type { TargetExaminationEvidence } from '@/main/modules/target-examinations/domain/TargetExaminationEvidence';
import type { CaseScopeLink } from '@/main/domain/caseScope';

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const LANE_ID = '33333333-3333-4333-8333-333333333333';

function harness() {
  const cases: TargetExaminationCase[] = [];
  const scopes: CaseScopeLink[] = [];
  const evidence: TargetExaminationEvidence[] = [];
  const entries: TargetExaminationEntry[] = [];
  const group = <T extends { caseId: string }>(caseIds: readonly string[], values: readonly T[]) => {
    const result = new Map<string, T[]>();
    for (const caseId of caseIds)
      result.set(
        caseId,
        values.filter((value) => value.caseId === caseId),
      );
    return result;
  };
  const repository: ITargetExaminationRepository = {
    appendCase: vi.fn((examination, initialScopes) => {
      cases.push(examination);
      scopes.push(...initialScopes);
    }),
    findCaseById: vi.fn((id) => cases.find((examination) => examination.id === id) ?? null),
    findAllCases: vi.fn(() => [...cases]),
    findCasesByScope: vi.fn((scope: TargetExaminationScope) => {
      const ids = new Set(
        scopes
          .filter((link) => link.scopeType === scope.scopeType && link.scopeId === scope.scopeId)
          .map((link) => link.caseId),
      );
      return cases.filter((examination) => ids.has(examination.id));
    }),
    appendScope: vi.fn((scope) => scopes.push(scope)),
    findScopesByCaseIds: vi.fn((ids) => group(ids, scopes)),
    appendEvidence: vi.fn((item) => evidence.push(item)),
    findEvidenceByCaseIds: vi.fn((ids) => group(ids, evidence)),
    appendEntry: vi.fn((entry) => entries.push(entry)),
    findEntriesByCaseIds: vi.fn((ids) => group(ids, entries)),
  };
  return {
    service: new TargetExaminationService(repository),
    guard: new EvidenceHoldCompetitionDataGuard(repository),
    cases,
    scopes,
    evidence,
    entries,
  };
}

function openCase(service: TargetExaminationService, laneId: string | null = LANE_ID) {
  return service.create({
    scopes: [{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }],
    issueKind: 'NO_SHOT_INDICATION',
    occurredAt: '2026-08-31T01:00:00.000Z',
    ...(laneId ? { laneId } : {}),
    firingPointNumber: 12,
    athleteName: 'Alex Athlete',
    summary: 'Expected shot was not shown',
    details: 'The athlete reported a fired shot while the monitor remained unchanged.',
    ruleReferences: 'ISSF 6.10.5, 6.10.8',
    openedBy: 'RTS Officer A',
  });
}

describe('TargetExaminationService', () => {
  it('keeps evidence and decisions append-only while deriving hold and case state', () => {
    const { service } = harness();
    const opened = openCase(service);

    expect(opened).toMatchObject({ status: 'OPEN', evidenceHoldActive: true, evidence: [], entries: [] });

    const withEvidence = service.addEvidence({
      caseId: opened.id,
      type: 'EST_LOG_PRINT',
      description: 'Independent backup-memory LOG printout',
      reference: 'sealed-envelope-12',
      contentHashSha256: 'A'.repeat(64),
      collectedBy: 'RTS Officer A',
      collectedAt: '2026-08-31T01:02:00.000Z',
    });
    expect(withEvidence.evidence[0]).toMatchObject({
      type: 'EST_LOG_PRINT',
      contentHashSha256: 'a'.repeat(64),
    });

    const decided = service.appendEntry({
      caseId: opened.id,
      type: 'DECISION',
      statement: 'EST record confirms the shot; scoring correction must be recorded separately.',
      ruleReference: 'ISSF 6.10.8.4',
      officialName: 'RTS Jury A',
    });
    expect(decided).toMatchObject({ status: 'OPEN', evidenceHoldActive: true });

    expect(() =>
      service.appendEntry({
        caseId: opened.id,
        type: 'CLOSED',
        statement: 'Review complete',
        officialName: 'RTS Jury A',
      }),
    ).toThrow('Release the evidence hold');

    const released = service.appendEntry({
      caseId: opened.id,
      type: 'HOLD_RELEASED',
      statement: 'RTS Jury authorized CLEAR LOG after all examination items were secured.',
      officialName: 'RTS Jury A',
    });
    expect(released.entries.at(-1)).toMatchObject({ type: 'HOLD_RELEASED', ruleReference: 'ISSF 6.10.8.3' });
    expect(released.evidenceHoldActive).toBe(false);

    const closed = service.appendEntry({
      caseId: opened.id,
      type: 'CLOSED',
      statement: 'Examination completed',
      officialName: 'RTS Jury A',
    });
    expect(closed.status).toBe('CLOSED');
    expect(() =>
      service.addEvidence({
        caseId: opened.id,
        type: 'OTHER',
        description: 'Late item',
        collectedBy: 'RTS Officer A',
        collectedAt: '2026-08-31T01:10:00.000Z',
      }),
    ).toThrow('reopened');

    const reopened = service.appendEntry({
      caseId: opened.id,
      type: 'REOPENED',
      statement: 'New material requires review',
      officialName: 'RTS Jury A',
    });
    expect(reopened).toMatchObject({ status: 'OPEN', evidenceHoldActive: true });
  });

  it('refuses each entry the examination state does not allow, void and closed first', () => {
    const { service } = harness();
    const opened = openCase(service);
    type Entry = Parameters<TargetExaminationService['appendEntry']>[0];
    const append = (type: Entry['type']) =>
      service.appendEntry({
        caseId: opened.id,
        type,
        statement: `${type} statement`,
        officialName: 'RTS Jury A',
        ruleReference: 'ISSF 6.10.8',
      } as Entry);
    const evidence = () =>
      service.addEvidence({
        caseId: opened.id,
        type: 'OTHER',
        description: 'Late item',
        collectedBy: 'RTS Officer A',
        collectedAt: '2026-08-31T01:10:00.000Z',
      });

    expect(() => append('HOLD_REINSTATED')).toThrow('The evidence hold is already active');
    expect(() => append('REOPENED')).toThrow('Only a closed target examination can be reopened');
    expect(() => append('CLOSED')).toThrow('Release the evidence hold before closing the examination');
    append('HOLD_RELEASED');
    expect(() => append('HOLD_RELEASED')).toThrow('The evidence hold has already been released');
    append('CLOSED');
    for (const type of ['NOTE', 'DECISION', 'HOLD_RELEASED', 'HOLD_REINSTATED', 'CLOSED'] as const) {
      expect(() => append(type)).toThrow('A closed target examination must be reopened before it can be changed');
    }
    expect(evidence).toThrow('A closed target examination must be reopened before it can be changed');
    expect(
      service.linkScope({
        caseId: opened.id,
        scope: { scopeType: 'EVENT', scopeId: EVENT_ID },
        linkedBy: 'RTS Jury A',
        note: 'Linked after closing',
      }).scopes,
    ).toHaveLength(2);
    append('VOID');
    for (const type of ['NOTE', 'REOPENED', 'VOID'] as const) {
      expect(() => append(type)).toThrow('A voided target examination cannot be changed');
    }
    expect(evidence).toThrow('A voided target examination cannot be changed');
  });

  it('supports append-only event linking without depending on the championship module', () => {
    const { service } = harness();
    const opened = openCase(service);

    const linked = service.linkScope({
      caseId: opened.id,
      scope: { scopeType: 'EVENT', scopeId: EVENT_ID },
      linkedBy: 'Competition Jury A',
      note: 'Linked after the championship result context was selected',
    });

    expect(linked.scopes.map((scope) => scope.scopeType)).toEqual(['COMPETITION', 'EVENT']);
    expect(service.listAll()).toHaveLength(1);
    expect(service.listByScope({ scopeType: 'EVENT', scopeId: EVENT_ID })).toHaveLength(1);
    expect(() =>
      service.linkScope({
        caseId: opened.id,
        scope: { scopeType: 'EVENT', scopeId: EVENT_ID },
        linkedBy: 'Competition Jury A',
      }),
    ).toThrow('already linked');
  });

  it('blocks only data operations covered by an active Lane or competition hold', () => {
    const { service, guard } = harness();
    const laneCase = openCase(service);

    expect(() =>
      guard.assertAllowed({ operation: 'RESET_LANE_SESSION', competitionId: COMPETITION_ID, laneId: LANE_ID }),
    ).toThrow(`target examination ${laneCase.id.slice(0, 8)}`);
    expect(() =>
      guard.assertAllowed({
        operation: 'RESET_LANE_SESSION',
        competitionId: COMPETITION_ID,
        laneId: '44444444-4444-4444-8444-444444444444',
      }),
    ).not.toThrow();
    expect(() => guard.assertAllowed({ operation: 'CLEAR_COMPETITION_DATA', competitionId: COMPETITION_ID })).toThrow(
      'Evidence hold is active',
    );

    service.appendEntry({
      caseId: laneCase.id,
      type: 'HOLD_RELEASED',
      statement: 'Evidence secured and data release authorized',
      officialName: 'RTS Jury A',
    });
    expect(() =>
      guard.assertAllowed({ operation: 'RESET_LANE_SESSION', competitionId: COMPETITION_ID, laneId: LANE_ID }),
    ).not.toThrow();

    openCase(service, null);
    expect(() =>
      guard.assertAllowed({
        operation: 'LEAVE_LANE',
        competitionId: COMPETITION_ID,
        laneId: '44444444-4444-4444-8444-444444444444',
      }),
    ).toThrow('Evidence hold is active');
  });
});
