import { snapshotOf } from '../../../../helpers/resultListSnapshot';
import { describe, expect, it, vi } from 'vitest';

import { PrintableResultLists } from '@/main/modules/result-publication/application/PrintableResultLists';
import type { RankedResultDto } from '@/shared/ipc/contracts';

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const eventRows = [{ id: 'event-row' }] as unknown as RankedResultDto[];
const relayRows = [{ id: 'relay-row' }] as unknown as RankedResultDto[];
const readiness = { supported: true } as never;

function lists(publication: Record<string, unknown>, approval: { officialName: string } | null) {
  const steps: string[] = [];
  const states = {
    read: vi.fn(() => {
      steps.push('state');
      return {
        verification: { currentApproval: approval },
        readiness,
        official: {},
        projections: { qualification: eventRows.map((result) => ({ result })) },
      } as never;
    }),
  };
  const statusWith = vi.fn(() => {
    steps.push('publication');
    return {
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION' as const,
      publicationCurrent: true,
      openProtestReferences: [],
      status: 'DRAFT' as const,
      postedAt: null,
      protestEndsAt: null,
      ...publication,
    };
  });
  const rows = {
    getByEvent: vi.fn(() => (steps.push('event rows'), eventRows)),
    getByRelay: vi.fn(() => (steps.push('relay rows'), relayRows)),
  };
  const readTransaction = <T>(read: () => T): T => {
    steps.push('begin');
    const value = read();
    steps.push('end');
    return value;
  };
  return {
    lists: new PrintableResultLists(snapshotOf(states, readTransaction), { statusWith }, rows),
    states,
    statusWith,
    rows,
    steps,
  };
}

describe('PrintableResultLists', () => {
  it('reads the results and their certification of the current Qualification list in one transaction', () => {
    const {
      lists: printable,
      states,
      statusWith,
      rows,
      steps,
    } = lists(
      {
        status: 'PROTEST_PENDING',
        postedAt: new Date('2026-08-01T09:00:00.000Z'),
        protestEndsAt: new Date('2026-08-01T09:20:00.000Z'),
        openProtestReferences: ['P-1'],
      },
      { officialName: 'Jury Chair' },
    );

    expect(printable.read(EVENT_ID)).toEqual({
      results: eventRows,
      certification: {
        status: 'PROTEST_PENDING',
        postedAt: '2026-08-01T09:00:00.000Z',
        protestEndsAt: '2026-08-01T09:20:00.000Z',
        approvalOfficialName: 'Jury Chair',
        publicationCurrent: true,
        protestPending: true,
      },
    });
    expect(steps).toEqual(['begin', 'state', 'publication', 'end']);
    expect(states.read).toHaveBeenCalledWith(EVENT_ID, 'QUALIFICATION');
    expect(statusWith).toHaveBeenCalledWith(EVENT_ID, 'QUALIFICATION', readiness);
    expect(rows.getByEvent).not.toHaveBeenCalled();
    expect(rows.getByRelay).not.toHaveBeenCalled();
  });

  it('reads a relay and marks a reference-only list without an approval', () => {
    const { lists: printable, rows } = lists({ referenceOnly: true, publicationCurrent: false }, null);

    expect(printable.read(EVENT_ID, 2)).toEqual({
      results: relayRows,
      certification: {
        status: 'DRAFT',
        postedAt: null,
        protestEndsAt: null,
        approvalOfficialName: null,
        publicationCurrent: false,
        referenceOnly: true,
        protestPending: false,
      },
    });
    expect(rows.getByRelay).toHaveBeenCalledWith(EVENT_ID, 2);
  });
});
