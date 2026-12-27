import { ISSF_2026_AR60_FINAL, JRSF_2026_BR60S_FINAL } from '@sasakiuri/saika-rules';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FinalControlService, type IFinalistRetirementTransport } from '@/main/modules/final-control';
import { SqliteFinalControlRepository } from '@/main/modules/final-control/infra/SqliteFinalControlRepository';
import { CompetitionTypeRegistry, competitionTypeFromRulePack } from '@/shared/competitionTypes';
import type { FinalControlLaneSnapshotDto } from '@/shared/ipc/contracts';

import { migratedDatabase } from '../../../../helpers/database';

const COMPETITION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMMAND_A = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const COMMAND_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const lanes: FinalControlLaneSnapshotDto[] = Array.from({ length: 8 }, (_, index) => ({
  laneId: `${index + 1}1111111-1111-4111-8111-111111111111`,
  athleteName: `Athlete ${index + 1}`,
  totalShotCount: 12,
  totalScoreX10: 1000 + index * 10,
  finished: false,
}));

/** The Final checkpoint ledger as SQLite stores and derives it. */
describe('Final control ledger', () => {
  let database: Database.Database;
  let service: FinalControlService;
  let retire: ReturnType<typeof vi.fn<IFinalistRetirementTransport['retire']>>;

  beforeEach(() => {
    database = migratedDatabase();
    const registry = new CompetitionTypeRegistry();
    registry.register(competitionTypeFromRulePack(ISSF_2026_AR60_FINAL));
    registry.register(competitionTypeFromRulePack(JRSF_2026_BR60S_FINAL));
    retire = vi.fn<IFinalistRetirementTransport['retire']>();
    service = new FinalControlService(new SqliteFinalControlRepository(database), registry, { retire });
  });

  afterEach(() => database.close());

  const decide = () =>
    service.recordDecision({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'AR60_FINAL',
      participantCount: 8,
      lanes,
      selectedLaneId: lanes[0]!.laneId,
      resolution: 'CLEAR_LOWEST',
      officialName: 'Jury A',
    });
  const entryRows = (decisionId: string) =>
    database
      .prepare(
        `SELECT entry_type, command_id, command_status, statement, official_name
         FROM final_control_entries WHERE decision_id = ? ORDER BY rowid`,
      )
      .all(decisionId);

  function nextCheckpoint() {
    const initial = {
      competitionId: COMPETITION_ID,
      competitionTypeId: 'AR60_FINAL',
      eventId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      participantCount: lanes.length,
      lanes,
      selectedLaneId: lanes[0]!.laneId,
      resolution: 'CLEAR_LOWEST' as const,
      officialName: 'Jury A',
    };
    const first = service.recordDecision(initial);
    service.recordCommandResult({
      decisionId: first.id,
      commandId: COMMAND_A,
      status: 'DONE',
      statement: 'Lane retired',
      officialName: 'CRO A',
    });
    return {
      ...initial,
      lanes: lanes.map((lane, index) => (index === 0 ? { ...lane, finished: true } : { ...lane, totalShotCount: 14 })),
      selectedLaneId: lanes[1]!.laneId,
    };
  }

  it('accepts a shuffled field with the previously retired Lane still finished', () => {
    const next = nextCheckpoint();
    expect(service.recordDecision({ ...next, lanes: next.lanes.reverse() })).toMatchObject({
      rank: 7,
      selectedLaneId: lanes[1]!.laneId,
    });
  });

  it.each(['swapped', 'missing'] as const)(
    'refuses a %s retired Lane even when the active count is correct',
    (condition) => {
      const next = nextCheckpoint();
      if (condition === 'swapped') {
        next.lanes[0] = { ...lanes[0]!, totalShotCount: 14 };
        next.lanes[1] = { ...lanes[1]!, finished: true };
        next.selectedLaneId = lanes[0]!.laneId;
      } else {
        next.lanes[0] = { ...next.lanes[0]!, laneId: COMMAND_B };
      }
      expect(service.assess(next)).toMatchObject({
        status: 'INCONSISTENT',
        candidateLaneIds: [],
        resolutionRequirement: null,
      });
      expect(() => service.recordDecision(next)).toThrow('retired Lane');
      expect(service.list(COMPETITION_ID)).toHaveLength(1);
    },
  );

  it('keeps a Final tied to its starting field, event and competition type', () => {
    const next = nextCheckpoint();
    const smaller = { ...next, lanes: next.lanes.slice(1), participantCount: 7 };
    expect(service.assess(smaller).status).toBe('INCONSISTENT');
    expect(() => service.recordDecision(smaller)).toThrow('participant count');
    const other = { ...next, competitionTypeId: JRSF_2026_BR60S_FINAL.eventCode };
    expect(service.assess(other).status).toBe('INCONSISTENT');
    expect(() => service.recordDecision(other)).toThrow('competition type');
    expect(() => service.recordDecision({ ...next, eventId: COMMAND_B })).toThrow('another event');
    expect(service.list(COMPETITION_ID)).toHaveLength(1);
  });

  it('keeps every command attempt and completes the decision with the first DONE result', () => {
    const decision = decide();
    expect(decision).toMatchObject({ afterShot: 12, rank: 8, voided: false, commandCompleted: false });

    service.recordCommandResult({
      decisionId: decision.id,
      commandId: COMMAND_A,
      status: 'TIMEOUT',
      statement: 'Lane command ended with timeout',
      officialName: 'CRO A',
    });
    const completed = service.recordCommandResult({
      decisionId: decision.id,
      commandId: COMMAND_B,
      status: 'DONE',
      statement: 'Lane retired as rank 8 after shot 12',
      officialName: 'CRO A',
    });

    expect(completed).toMatchObject({ voided: false, commandCompleted: true });
    expect(completed.commandAttempts.map((attempt) => [attempt.commandId, attempt.status])).toEqual([
      [COMMAND_A, 'TIMEOUT'],
      [COMMAND_B, 'DONE'],
    ]);
    expect(entryRows(decision.id)).toEqual([
      {
        entry_type: 'COMMAND_RESULT',
        command_id: COMMAND_A,
        command_status: 'TIMEOUT',
        statement: 'Lane command ended with timeout',
        official_name: 'CRO A',
      },
      {
        entry_type: 'COMMAND_RESULT',
        command_id: COMMAND_B,
        command_status: 'DONE',
        statement: 'Lane retired as rank 8 after shot 12',
        official_name: 'CRO A',
      },
    ]);
  });

  it('retires the decided Lane and records its answer until the Lane acknowledges', async () => {
    const decision = decide();
    retire
      .mockResolvedValueOnce({ commandId: COMMAND_A, lanes: [{ laneId: lanes[0]!.laneId, status: 'timeout' }] })
      .mockResolvedValueOnce({
        commandId: COMMAND_B,
        lanes: [{ laneId: lanes[0]!.laneId, status: 'error', error: { code: 'REJECTED', message: 'Not in MATCH' } }],
      })
      .mockResolvedValueOnce({ commandId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', lanes: [] })
      .mockResolvedValueOnce({
        commandId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        lanes: [{ laneId: lanes[0]!.laneId, status: 'done' }],
      });

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await service.retire({ decisionId: decision.id, officialName: 'CRO A' });
    }

    expect(retire).toHaveBeenCalledWith({
      competitionId: COMPETITION_ID,
      laneId: lanes[0]!.laneId,
      checkpointId: decision.id,
      rank: 8,
      afterShot: 12,
    });
    expect(entryRows(decision.id)).toEqual([
      {
        entry_type: 'COMMAND_RESULT',
        command_id: COMMAND_A,
        command_status: 'TIMEOUT',
        statement: 'Lane command ended with timeout',
        official_name: 'CRO A',
      },
      {
        entry_type: 'COMMAND_RESULT',
        command_id: COMMAND_B,
        command_status: 'ERROR',
        statement: 'Not in MATCH',
        official_name: 'CRO A',
      },
      {
        entry_type: 'COMMAND_RESULT',
        command_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        command_status: 'TIMEOUT',
        statement: 'Lane command ended with timeout',
        official_name: 'CRO A',
      },
      {
        entry_type: 'COMMAND_RESULT',
        command_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        command_status: 'DONE',
        statement: 'Lane retired as rank 8 after shot 12',
        official_name: 'CRO A',
      },
    ]);
    expect(service.list(COMPETITION_ID)[0]).toMatchObject({ commandCompleted: true });
  });

  it('commands nothing for a voided decision and returns a retired decision unchanged', async () => {
    const voided = decide();
    service.voidDecision({ decisionId: voided.id, reason: 'Wrong Lane', officialName: 'Jury A' });
    await expect(service.retire({ decisionId: voided.id, officialName: 'CRO A' })).rejects.toThrow(
      'Cannot append a command result to a voided Final decision',
    );

    const decision = decide();
    service.recordCommandResult({
      decisionId: decision.id,
      commandId: COMMAND_A,
      status: 'DONE',
      statement: 'Lane retired as rank 8 after shot 12',
      officialName: 'CRO A',
    });
    await expect(service.retire({ decisionId: decision.id, officialName: 'CRO B' })).resolves.toMatchObject({
      commandCompleted: true,
      commandAttempts: [expect.objectContaining({ commandId: COMMAND_A })],
    });
    expect(retire).not.toHaveBeenCalled();
  });

  it('keeps a retirement decision in force while the Lane response is pending', async () => {
    const decision = decide();
    const cancel = () =>
      service.voidDecision({ decisionId: decision.id, reason: 'Wrong Lane', officialName: 'Jury A' });
    retire.mockImplementationOnce(async () => {
      expect(cancel).toThrow('Final retirement is in progress');
      return { commandId: COMMAND_A, lanes: [{ laneId: lanes[0]!.laneId, status: 'done' }] };
    });
    await expect(service.retire({ decisionId: decision.id, officialName: 'CRO A' })).resolves.toMatchObject({
      voided: false,
      commandCompleted: true,
      commandAttempts: [{ status: 'DONE' }],
    });
    expect(cancel).toThrow('completed cannot be voided');
  });

  it('allows a void immediately after a failed retirement', async () => {
    const decision = decide();
    retire.mockRejectedValueOnce(new Error('Offline'));
    const result = service.retire({ decisionId: decision.id, officialName: 'CRO A' });
    const cancelled = result.catch(() =>
      service.voidDecision({ decisionId: decision.id, reason: 'Wrong Lane', officialName: 'Jury A' }),
    );
    await expect(cancelled).resolves.toMatchObject({ voided: true });
    await expect(result).rejects.toThrow('Offline');
  });

  it('retires a decision once when the retirement is requested twice at once', async () => {
    const decision = decide();
    retire.mockResolvedValue({ commandId: COMMAND_A, lanes: [{ laneId: lanes[0]!.laneId, status: 'done' }] });

    await Promise.all([
      service.retire({ decisionId: decision.id, officialName: 'CRO A' }),
      service.retire({ decisionId: decision.id, officialName: 'CRO A' }),
    ]);

    expect(retire).toHaveBeenCalledTimes(1);
    expect(entryRows(decision.id)).toHaveLength(1);
  });

  it('records nothing when the retirement cannot be sent', async () => {
    const decision = decide();
    retire.mockRejectedValue(new Error('MQTT broker is not connected'));

    await expect(service.retire({ decisionId: decision.id, officialName: 'CRO A' })).rejects.toThrow(
      /^MQTT broker is not connected$/,
    );
    expect(entryRows(decision.id)).toEqual([]);
  });

  it('accepts the same command result again but refuses another status for it', () => {
    const decision = decide();
    const result = {
      decisionId: decision.id,
      commandId: COMMAND_A,
      status: 'DONE' as const,
      statement: 'Lane retired as rank 8 after shot 12',
      officialName: 'CRO A',
    };
    service.recordCommandResult(result);

    expect(service.recordCommandResult(result).commandAttempts).toHaveLength(1);
    expect(() => service.recordCommandResult({ ...result, status: 'ERROR' })).toThrow(
      'The command result was already recorded with another status',
    );
  });

  it('voids a decision before its Lane command completed and then refuses command results', () => {
    const decision = decide();
    const voided = service.voidDecision({ decisionId: decision.id, reason: 'Wrong Lane', officialName: 'Jury A' });

    expect(voided).toMatchObject({ voided: true, commandCompleted: false });
    expect(
      service.assess({ competitionId: COMPETITION_ID, competitionTypeId: 'AR60_FINAL', participantCount: 8, lanes }),
    ).toMatchObject({ status: 'READY', expectedRank: 8 });
    expect(() =>
      service.recordCommandResult({
        decisionId: decision.id,
        commandId: COMMAND_A,
        status: 'DONE',
        statement: 'Lane retired as rank 8 after shot 12',
        officialName: 'CRO A',
      }),
    ).toThrow('Cannot append a command result to a voided Final decision');
  });
});
