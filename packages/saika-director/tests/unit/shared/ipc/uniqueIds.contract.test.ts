import { describe, expect, it } from 'vitest';
import { resultsContract } from '@/shared/ipc/contracts';

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const RESULT_ID = '33333333-3333-4333-8333-333333333333';

describe('unique IPC identifiers', () => {
  it('rejects duplicate result IDs when confirming results', () => {
    const result = resultsContract.procedures.confirm.input.safeParse({
      eventId: EVENT_ID,
      resultIds: [RESULT_ID, RESULT_ID],
    });

    expect(result.success).toBe(false);
  });
});
