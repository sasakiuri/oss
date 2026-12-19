import { describe, expect, it } from 'vitest';

import { createProtestFormDraft, assessProtestFormDraft } from '@/renderer/infrastructure/forms/ProtestFormDraft';
import { protestPdfLayouts } from '@/renderer/infrastructure/forms/ProtestPdfLayouts';
import { createProtestFormTransfer } from '@/renderer/infrastructure/forms/ProtestFormTransfer';

import { protestFixture, APPEAL_ID, PROTEST_ID } from '../../../../helpers/protestFixture';

describe('official form completion', () => {
  it.each(['WRITTEN', 'APPEAL'] as const)('keeps each %s field and signature in its original phase and PDF', (kind) => {
    const written = kind === 'WRITTEN';
    const protest = written ? protestFixture() : protestFixture({ id: APPEAL_ID, kind, parentProtestId: PROTEST_ID });
    const draft = createProtestFormDraft(
      createProtestFormTransfer(protest, { timeZone: 'UTC', parent: protestFixture() }),
    );
    const submitted = written
      ? ['event', 'jury', 'actionDate', 'actionTime', 'subject', 'reason', 'submittedBy']
      : ['reason', 'nation', 'submittedBy'];
    const received = ['receiptDate', 'receiptTime', 'fee', 'receiver'];
    const decided = [
      'meetingDate',
      'meetingTime',
      'decision',
      'decisionReason',
      'chair',
      'notificationDate',
      'notificationTime',
      'feeDisposition',
    ];
    expect(draft.fields.map(({ id, phase }) => [id, phase])).toEqual([
      ...submitted.map((id) => [id, 'SUBMISSION']),
      ...received.map((id) => [id, 'RECEIPT']),
      ...decided.map((id) => [id, 'DECISION']),
    ]);
    expect(draft.signatures.map(({ id, phase }) => [id, phase])).toEqual(
      written
        ? [
            ['signature-7', 'SUBMISSION'],
            ['signature-12', 'RECEIPT'],
            ['signature-18', 'DECISION'],
          ]
        : [
            ['signature-3', 'SUBMISSION'],
            ['signature-8', 'RECEIPT'],
            ['signature-14', 'DECISION'],
            ['signature-18', 'DECISION'],
          ],
    );
    const boxes = protestPdfLayouts.find(({ code }) => code === draft.code)!.boxes;
    expect(boxes.map(({ field }) => field).sort()).toEqual(
      [...submitted, ...received, ...decided, 'receiver', 'decision'].sort(),
    );
    expect(boxes.filter(({ field }) => field === 'decision').map(({ when }) => when)).toEqual(['Upheld', 'Denied']);
  });

  it('separates draft entries from records and signatures from printable values', () => {
    const protest = protestFixture();
    const original = structuredClone(protest);
    const transfer = createProtestFormTransfer(protest, { timeZone: 'Asia/Tokyo' });
    const draft = createProtestFormDraft(transfer, { event: 'Air rifle', jury: 'RTS', signature: 'not a signature' });
    expect(protest).toEqual(original);
    expect(draft.fields.find((field) => field.id === 'event')).toMatchObject({ value: 'Air rifle', origin: 'entered' });
    expect(draft.fields.some((field) => field.id === 'signature')).toBe(false);
    expect(draft.fields.find((field) => field.id === 'receiptTime')?.value).toBe('09:10:00');
    expect(assessProtestFormDraft(draft, 'SUBMISSION', new Set())).toEqual([
      'Confirm Submitter signature on the signed form',
    ]);
    expect(assessProtestFormDraft(draft, 'DECISION', new Set())).toContain('Complete Jury meeting date');
  });
  it('requires the matching original protest attachment and each declared supporting document', () => {
    const transfer = createProtestFormTransfer(
      protestFixture({ id: APPEAL_ID, kind: 'APPEAL', parentProtestId: PROTEST_ID }),
      { timeZone: 'UTC', nation: 'JPN', parent: protestFixture() },
    );
    const draft = createProtestFormDraft(transfer);
    const checks = new Set(draft.signatures.map((signature) => signature.id));
    expect(assessProtestFormDraft(draft, 'SUBMISSION', checks, ['EST original'])).toEqual([
      'Confirm the original Protest Form P attachment (P-42)',
      'Confirm attachment: EST original',
    ]);
    checks.add('original-protest');
    checks.add('attachment:EST original');
    expect(assessProtestFormDraft(draft, 'SUBMISSION', checks, ['EST original'])).toEqual([]);
  });
});
