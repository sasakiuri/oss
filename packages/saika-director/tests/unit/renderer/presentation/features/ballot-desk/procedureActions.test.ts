// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import {
  availableOperations,
  closeCasePayload,
  externalReferralPayload,
  formFields,
  linkCasesPayload,
  procedureActionName,
  readProcedureAction,
  referralCopy,
  routeCasePayload,
} from '@/renderer/presentation/features/ballot-desk/procedureActions';
import type { ProcedureView } from '@/shared/ipc/contracts/caseProcedure.schema';

const id = () => crypto.randomUUID();
const digest = (hex: string) => 'sha256:' + hex.repeat(64);
const policyPin = { manifestDigest: digest('1'), policyRevision: '3' };

function record(deskActions: Partial<ProcedureView['deskActions']> = {}, extra: Partial<ProcedureView> = {}) {
  return {
    caseId: id(),
    receiptNumber: id(),
    caseKind: 'GENERAL_PROTEST',
    lifecycle: 'RECEIVED',
    caseRevision: '2',
    decisionHeadId: null,
    scope: { meetId: id(), coverage: 'MEET', eventIds: [], roundIds: [], attemptIds: [], cellIds: [] },
    deskActions: {
      routePolicyIds: [],
      canLink: false,
      referralAuthorities: [],
      canCloseHandover: false,
      noticeIds: [],
      applicationBarrierId: null,
      ...deskActions,
    },
    ...extra,
  } as unknown as ProcedureView;
}

/** The fields of a form, as `formFields` reads them. */
function fields(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return formFields(data);
}

describe('formFields', () => {
  it('reads trimmed text and an empty text for a missing field', () => {
    const field = fields({ reason: '  Late filing \n' });
    expect(field('reason')).toBe('Late filing');
    expect(field('policy')).toBe('');
  });
});

describe('routeCasePayload', () => {
  it('takes the admissibility finding and the edition of a hearing procedure', () => {
    const policyId = id();
    const shown = record({
      routePolicyIds: [policyId],
      hearingPolicies: [{ policyId, method: 'PANEL', authorityRoles: ['Jury'], policyPin }],
    });
    expect(routeCasePayload(shown, fields({ policy: policyId, admission: 'ADMISSIBLE', reason: 'Hear it' }))).toEqual({
      caseId: shown.caseId,
      expectedCaseRevision: '2',
      policyId,
      admissibility: 'ADMISSIBLE',
      policyPin,
      bodyId: null,
      routeReason: 'Hear it',
    });
    expect(routeCasePayload(shown, fields({ policy: policyId, reason: 'Hear it' })).admissibility).toBe('UNDECIDED');
  });

  it('routes an admitted appeal to its merits authority as admissible', () => {
    const policyId = id();
    const pin = { ...policyPin, policyRevision: '4' };
    const shown = record({
      routePolicyIds: [policyId],
      appealMeritsHandoff: { admissionDecisionId: id(), policyId, policyPin: pin },
      hearingPolicies: [{ policyId, method: 'PANEL', authorityRoles: ['Jury'], policyPin }],
    });
    expect(routeCasePayload(shown, fields({ policy: policyId, admission: 'UNDECIDED' }))).toMatchObject({
      admissibility: 'ADMISSIBLE',
      policyPin: pin,
    });
  });

  it('pins an external procedure without admitting the case and pins nothing for an unlisted policy', () => {
    const policyId = id();
    const shown = record({
      routePolicyIds: [policyId],
      externalProcedures: [{ policyId, referralAuthorities: ['Inspection office'], policyPin }],
    });
    expect(routeCasePayload(shown, fields({ policy: policyId, admission: 'ADMISSIBLE' }))).toMatchObject({
      admissibility: 'UNDECIDED',
      policyPin,
    });
    expect(routeCasePayload(shown, fields({ policy: id() }))).not.toHaveProperty('policyPin');
  });
});

describe('linkCasesPayload', () => {
  it('lists the case first and splits the related IDs at spaces, commas and lines', () => {
    const shown = record();
    expect(
      linkCasesPayload(
        shown,
        fields({ others: ' one, two\nthree  four,,', relation: 'SAME_INCIDENT', reason: 'Same' }),
      ),
    ).toEqual({ caseIds: [shown.caseId, 'one', 'two', 'three', 'four'], relation: 'SAME_INCIDENT', reason: 'Same' });
  });
});

describe('externalReferralPayload', () => {
  it('refers the case scope with one evidence reference per line', () => {
    const shown = record();
    expect(
      externalReferralPayload(
        shown,
        fields({ authority: 'Panel B', reason: 'Remit', materials: `DOCUMENT ${digest('a')}\n\n  OPERATOR_RECORD x ` }),
      ),
    ).toEqual({
      caseId: shown.caseId,
      expectedCaseRevision: '2',
      authorityName: 'Panel B',
      affectedScope: shown.scope,
      reason: 'Remit',
      evidenceRefs: [
        { kind: 'DOCUMENT', digest: digest('a') },
        { kind: 'OPERATOR_RECORD', digest: 'x' },
      ],
    });
  });

  it('refuses an evidence line with more than a kind and a digest', () => {
    expect(() => externalReferralPayload(record(), fields({ materials: 'DOCUMENT a b' }))).toThrow(
      'Enter one evidence kind and digest per line.',
    );
  });
});

describe('closeCasePayload', () => {
  it('closes with the closure the issued decision offers and without a handover', () => {
    const decisionId = id();
    const noticeId = id();
    const shown = record(
      { canCloseInadmissible: true, noticeIds: [noticeId], applicationBarrierId: decisionId },
      { decisionHeadId: decisionId },
    );
    expect(closeCasePayload(shown, fields({ closure: 'REFERRED', reason: 'Checked' }))).toEqual({
      caseId: shown.caseId,
      expectedCaseRevision: '2',
      decisionId,
      closure: 'INADMISSIBLE',
      reason: 'Checked',
      noticeIds: [noticeId],
      applicationBarrierId: decisionId,
    });
  });

  it('prefers an accepted withdrawal, then inadmissibility, then a resolved case', () => {
    const withdrawal = { requestId: id(), partyId: id(), ruleRef: {} } as never;
    const closure = (actions: Partial<ProcedureView['deskActions']>) =>
      closeCasePayload(record(actions), fields({ closure: 'CLOSED_UNRESOLVED' })).closure;
    expect(closure({ acceptedWithdrawal: withdrawal, canCloseInadmissible: true, canCloseResolved: true })).toBe(
      'WITHDRAWAL_ACCEPTED',
    );
    expect(closure({ canCloseInadmissible: true, canCloseResolved: true })).toBe('INADMISSIBLE');
    expect(closure({ canCloseResolved: true })).toBe('RESOLVED');
    expect(closure({})).toBe('CLOSED_UNRESOLVED');
  });

  it('hands the referred case over with one obligation per line and its evidence', () => {
    const referralId = id();
    const shown = record({ canCloseHandover: true }, { referral: { referralId } as ProcedureView['referral'] });
    expect(
      closeCasePayload(
        shown,
        fields({
          closure: 'REFERRED',
          reason: 'Handed over',
          person: 'person',
          nextAction: 'Await the ruling',
          outstanding: ' Return the target \r\n\nNotify the athlete ',
          acceptance: `SIGNED_MINUTES ${digest('c')}`,
          notification: `NOTICE_PROOF ${digest('d')}`,
        }),
      ).handover,
    ).toEqual({
      referralId,
      responsiblePersonId: 'person',
      nextAction: 'Await the ruling',
      outstandingObligations: ['Return the target', 'Notify the athlete'],
      acceptanceEvidence: [{ kind: 'SIGNED_MINUTES', digest: digest('c') }],
      notificationEvidence: [{ kind: 'NOTICE_PROOF', digest: digest('d') }],
    });
  });
});

describe('readProcedureAction', () => {
  it('returns the checked operation', () => {
    const shown = record({ canLink: true });
    const other = id();
    expect(
      readProcedureAction(shown, 'LinkCases', fields({ others: other, relation: 'SAME_INCIDENT', reason: 'Same' })),
    ).toEqual({
      operation: 'LinkCases',
      payload: { caseIds: [shown.caseId, other], relation: 'SAME_INCIDENT', reason: 'Same' },
    });
  });

  it('names the first invalid field', () => {
    expect(() =>
      readProcedureAction(record(), 'LinkCases', fields({ relation: 'SAME_INCIDENT', reason: 'x' })),
    ).toThrow('Check payload.caseIds.');
    expect(() => readProcedureAction(record(), 'ReferToExternalAuthority', fields({ authority: 'Panel' }))).toThrow(
      'Check payload.reason.',
    );
  });

  it('refuses a case listed twice after the field check', () => {
    const shown = record();
    const other = id();
    const link = (others: string) =>
      readProcedureAction(shown, 'LinkCases', fields({ others, relation: 'SAME_INCIDENT', reason: 'Same' }));
    expect(() => link(`${other} ${other}`)).toThrow('Enter each case ID only once.');
    expect(() => link(shown.caseId)).toThrow('Enter each case ID only once.');
    expect(() => link(`${other} ${other} not-an-id`)).toThrow('Check payload.caseIds.3.');
  });
});

describe('availableOperations and procedureActionName', () => {
  it('offers the operations in the desk order with names for the case', () => {
    const shown = record({
      routePolicyIds: [id()],
      canLink: true,
      referralAuthorities: ['Panel B'],
      canCloseHandover: true,
    });
    expect(availableOperations(shown).map((operation) => procedureActionName(shown, operation))).toEqual([
      'Select referral procedure',
      'Link cases',
      'Record external referral',
      'Close with handover',
    ]);
    expect(availableOperations(record())).toEqual([]);
    expect(availableOperations(record({ canCloseResolved: true }))).toEqual(['CloseProcedureCase']);
  });

  it('names the route and the closure after the procedure the case is in', () => {
    const hearing = { routePolicyIds: [id()], hearingPolicies: [{ policyId: id() }] } as never;
    expect(procedureActionName(record(hearing), 'RouteCase')).toBe('Route case for hearing');
    expect(procedureActionName(record(hearing, { lifecycle: 'ROUTED' }), 'RouteCase')).toBe('Review admissibility');
    expect(procedureActionName(record({}, { caseKind: 'APPEAL' }), 'RouteCase')).toBe(
      'Route appeal for admissibility review',
    );
    expect(procedureActionName(record({ appealMeritsHandoff: {} as never }, { caseKind: 'APPEAL' }), 'RouteCase')).toBe(
      'Route admitted appeal for hearing',
    );
    expect(procedureActionName(record({ canCloseResolved: true }), 'CloseProcedureCase')).toBe('Close resolved case');
    expect(procedureActionName(record({ canCloseInadmissible: true }), 'CloseProcedureCase')).toBe(
      'Close inadmissible appeal',
    );
    expect(procedureActionName(record({ acceptedWithdrawal: {} as never }), 'CloseProcedureCase')).toBe(
      'Close after accepted withdrawal',
    );
  });
});

describe('referralCopy', () => {
  const referral = {
    referralId: id(),
    authorityName: 'Panel B',
    reason: 'Remit',
    referredByPersonId: id(),
    referredAt: '2026-12-01T10:00:00Z',
    caseRevision: '1',
    evidenceRefs: [{ kind: 'DOCUMENT' as const, digest: digest('a') }],
  };

  it('copies the referral of the current case while it is the shown one', () => {
    const shown = record({}, { referral });
    expect(JSON.stringify(referralCopy(shown, { ...shown, caseRevision: '3' }))).toBe(
      JSON.stringify({
        caseId: shown.caseId,
        receiptNumber: shown.receiptNumber,
        referralId: referral.referralId,
        authorityName: 'Panel B',
        reason: 'Remit',
        referredAt: referral.referredAt,
        caseRevision: '1',
        evidenceRefs: referral.evidenceRefs,
      }),
    );
  });

  it('copies nothing when the referral changed or has no evidence list', () => {
    const shown = record({}, { referral });
    expect(referralCopy(shown, { ...shown, referral: { ...referral, referralId: id() } })).toBeNull();
    expect(referralCopy(shown, { ...shown, referral: { ...referral, evidenceRefs: undefined } })).toBeNull();
    expect(referralCopy(shown, { ...shown, referral: undefined })).toBeNull();
  });
});
