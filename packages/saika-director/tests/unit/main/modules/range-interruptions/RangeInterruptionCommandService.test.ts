import type Database from 'better-sqlite3';
import { type Mocked, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RangeInterruptionCommandService } from '@/main/modules/range-interruptions/application/RangeInterruptionCommandService';
import { RangeInterruptionService } from '@/main/modules/range-interruptions/application/RangeInterruptionService';
import type {
  InterruptionCommandResult,
  IRangeInterruptionCommandTransport,
} from '@/main/modules/range-interruptions/domain/IRangeInterruptionCommandTransport';
import { SqliteQualificationRecoveryExecutionRepository } from '@/main/modules/range-interruptions/infra/SqliteQualificationRecoveryExecutionRepository';
import { SqliteQualificationRecoverySettlementRepository } from '@/main/modules/range-interruptions/infra/SqliteQualificationRecoverySettlementRepository';
import { SqliteRangeInterruptionRepository } from '@/main/modules/range-interruptions/infra/SqliteRangeInterruptionRepository';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes';

import { migratedDatabase } from '../../../../helpers/database';

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const LANE_A = '44444444-4444-4444-8444-444444444444';
const LANE_B = '55555555-5555-4555-8555-555555555555';
const COMMAND_A = '66666666-6666-4666-8666-666666666666';
const COMMAND_B = '77777777-7777-4777-8777-777777777777';
const NOW = new Date('2026-08-31T01:10:00.000Z');

function laneResult(
  action: InterruptionCommandResult['action'],
  lanes: InterruptionCommandResult['lanes'],
  commandId = COMMAND_A,
): InterruptionCommandResult {
  return { commandId, action, success: lanes.every((lane) => lane.status === 'done'), lanes };
}

describe('RangeInterruptionCommandService', () => {
  let database: Database.Database;
  let ledger: RangeInterruptionService;
  let transport: Mocked<IRangeInterruptionCommandTransport>;
  let service: RangeInterruptionCommandService;

  beforeEach(() => {
    database = migratedDatabase();
    const repository = new SqliteRangeInterruptionRepository(database);
    ledger = new RangeInterruptionService(
      repository,
      new CompetitionTypeRegistry(),
      new SqliteQualificationRecoveryExecutionRepository(database),
      new SqliteQualificationRecoverySettlementRepository(database),
    );
    transport = { lane: vi.fn(), range: vi.fn() };
    service = new RangeInterruptionCommandService(ledger, transport, () => NOW);
  });

  afterEach(() => database.close());

  const open = (laneId?: string) =>
    ledger.create({
      scopes: [{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }],
      cause: 'ATHLETE_NON_FAULT',
      phase: 'MATCH',
      startedAt: '2026-08-31T01:00:00.000Z',
      remainingSecondsAtStart: 240,
      ...(laneId ? { laneId } : {}),
      summary: 'Interruption',
      details: 'Facts',
      openedBy: 'Officer A',
    });
  const grant = async (caseId: string, unlimitedSightingShots = false) => {
    await ledger.appendEntry({
      caseId,
      type: 'ENDED',
      occurredAt: '2026-08-31T01:03:00.000Z',
      statement: 'Service restored',
      officialName: 'Officer A',
    });
    return ledger.appendEntry({
      caseId,
      type: 'TIME_GRANTED',
      occurredAt: '2026-08-31T01:03:10.000Z',
      statement: 'Jury grant',
      officialName: 'Jury A',
      ruleReference: 'ISSF 6.11.3.1',
      extensionSeconds: 60,
      authorizedRemainingSeconds: 300,
      unlimitedSightingShots,
      incidentReportReference: 'RIR-1',
    });
  };
  const entryRows = (caseId: string) =>
    database
      .prepare(
        `SELECT entry_type AS type, occurred_at, statement, official_name, rule_reference, command_id
         FROM range_interruption_entries WHERE case_id = ? AND entry_type NOT IN ('ENDED', 'TIME_GRANTED')
         ORDER BY rowid`,
      )
      .all(caseId);

  describe('Lane commands', () => {
    it('records the timer capture of an acknowledged Lane STOP', async () => {
      const opened = await open(LANE_A);
      transport.lane.mockResolvedValue(
        laneResult('pause-timer', [
          {
            laneId: LANE_A,
            status: 'done',
            acknowledgedAt: '2026-08-31T01:00:02.000Z',
            data: { capturedAt: '2026-08-31T01:00:01.000Z', remainingSeconds: 238, totalSeconds: 600 },
          },
        ]),
      );

      await service.applyLaneCommand({
        caseId: opened.id,
        competitionId: COMPETITION_ID,
        operation: 'PAUSE',
        officialName: 'Officer A',
      });

      expect(transport.lane).toHaveBeenCalledWith({
        operation: 'PAUSE',
        competitionId: COMPETITION_ID,
        laneId: LANE_A,
        interruptionId: opened.id,
      });
      expect(entryRows(opened.id)).toEqual([
        {
          type: 'PAUSE_APPLIED',
          occurred_at: '2026-08-31T01:00:01.000Z',
          statement: 'Lane STOP acknowledged; timer captured at 3:58 remaining of 10:00.',
          official_name: 'Officer A',
          rule_reference: 'ISSF 6.10.9 / 6.11.3',
          command_id: COMMAND_A,
        },
      ]);
    });

    it('resumes the Lane with the latest recorded grant and then MATCH fire', async () => {
      const opened = await open(LANE_A);
      await grant(opened.id, true);
      transport.lane
        .mockResolvedValueOnce(
          laneResult('resume-timer', [{ laneId: LANE_A, status: 'done', acknowledgedAt: '2026-08-31T01:05:00.000Z' }]),
        )
        .mockResolvedValueOnce(
          laneResult(
            'resume-match',
            [{ laneId: LANE_A, status: 'done', acknowledgedAt: '2026-08-31T01:06:00.000Z' }],
            COMMAND_B,
          ),
        );

      await service.applyLaneCommand({
        caseId: opened.id,
        competitionId: COMPETITION_ID,
        operation: 'RESUME',
        officialName: 'Jury A',
      });
      const resumed = await service.applyLaneCommand({
        caseId: opened.id,
        competitionId: COMPETITION_ID,
        operation: 'MATCH_RESUME',
        officialName: 'Jury A',
      });

      expect(transport.lane.mock.calls.map(([input]) => input)).toEqual([
        {
          operation: 'RESUME',
          authorizedRemainingSeconds: 300,
          unlimitedSightingShots: true,
          competitionId: COMPETITION_ID,
          laneId: LANE_A,
          interruptionId: opened.id,
        },
        { operation: 'MATCH_RESUME', competitionId: COMPETITION_ID, laneId: LANE_A, interruptionId: opened.id },
      ]);
      expect(resumed.status).toBe('RESUMED');
      expect(entryRows(opened.id)).toEqual([
        {
          type: 'RESUME_APPLIED',
          occurred_at: '2026-08-31T01:05:00.000Z',
          statement: 'Authorized timer resumed at 5:00 in SIGHTING mode.',
          official_name: 'Jury A',
          rule_reference: 'ISSF 6.10.9 / 6.11.3',
          command_id: COMMAND_A,
        },
        {
          type: 'MATCH_RESUMED',
          occurred_at: '2026-08-31T01:06:00.000Z',
          statement: 'MATCH fire resumed after the authorized unlimited sighting shots.',
          official_name: 'Jury A',
          rule_reference: 'ISSF 6.10.9 / 6.11.3.2',
          command_id: COMMAND_B,
        },
      ]);
    });

    it('resumes the Lane once when the resume is requested twice at once', async () => {
      const opened = await open(LANE_A);
      await grant(opened.id);
      transport.lane.mockResolvedValue(
        laneResult('resume-timer', [{ laneId: LANE_A, status: 'done', acknowledgedAt: '2026-08-31T01:05:00.000Z' }]),
      );
      const resume = () =>
        service.applyLaneCommand({
          caseId: opened.id,
          competitionId: COMPETITION_ID,
          operation: 'RESUME',
          officialName: 'Jury A',
        });

      const [first, second] = await Promise.allSettled([resume(), resume()]);

      expect(first.status).toBe('fulfilled');
      expect(second).toMatchObject({ status: 'rejected' });
      expect(transport.lane).toHaveBeenCalledTimes(1);
      expect(entryRows(opened.id).map((row) => (row as { type: string }).type)).toEqual(['RESUME_APPLIED']);
    });

    it('records nothing when the Lane rejects the command', async () => {
      const opened = await open(LANE_A);
      await grant(opened.id);
      transport.lane.mockResolvedValue(
        laneResult('resume-timer', [
          { laneId: LANE_A, status: 'error', error: { code: 'REJECTED', message: 'No matching interruption' } },
        ]),
      );

      await expect(
        service.applyLaneCommand({
          caseId: opened.id,
          competitionId: COMPETITION_ID,
          operation: 'RESUME',
          officialName: 'Jury A',
        }),
      ).rejects.toThrow(/^No matching interruption$/);
      expect(entryRows(opened.id)).toEqual([]);
    });

    it('checks for an affected Lane before looking up the competition or evaluating the transition', async () => {
      const opened = await open();
      await expect(
        service.applyLaneCommand({
          caseId: opened.id,
          competitionId: '99999999-9999-4999-8999-999999999999',
          operation: 'MATCH_RESUME',
          officialName: 'Officer A',
        }),
      ).rejects.toThrow(/^This range interruption has no affected Lane$/);
      expect(transport.lane).not.toHaveBeenCalled();
    });

    it('sends nothing the ledger would not record', async () => {
      const opened = await open(LANE_A);
      const command = (operation: 'PAUSE' | 'RESUME' | 'MATCH_RESUME', competitionId = COMPETITION_ID) =>
        service.applyLaneCommand({ caseId: opened.id, competitionId, operation, officialName: 'Officer A' });

      await expect(command('MATCH_RESUME')).rejects.toThrow(
        /^The Lane timer must be resumed before MATCH fire is resumed$/,
      );
      await expect(command('PAUSE', '99999999-9999-4999-8999-999999999999')).rejects.toThrow(
        `Competition 99999999-9999-4999-8999-999999999999 is not linked to range interruption ${opened.id}`,
      );
      await ledger.appendEntry({
        caseId: opened.id,
        type: 'VOID',
        occurredAt: '2026-08-31T01:01:00.000Z',
        statement: 'Opened in error',
        officialName: 'Officer A',
      });
      await expect(command('PAUSE')).rejects.toThrow(/^A voided range interruption cannot be changed$/);
      expect(transport.lane).not.toHaveBeenCalled();
    });

    it('reports a refused ledger entry with the audit prefix when the record changed during the command', async () => {
      const opened = await open(LANE_A);
      transport.lane.mockImplementation(async () => {
        await ledger.appendEntry({
          caseId: opened.id,
          type: 'VOID',
          occurredAt: '2026-08-31T01:01:00.000Z',
          statement: 'Voided by another official',
          officialName: 'Jury A',
        });
        return laneResult('pause-timer', [
          { laneId: LANE_A, status: 'done', data: { remainingSeconds: 238, totalSeconds: 600 } },
        ]);
      });

      await expect(
        service.applyLaneCommand({
          caseId: opened.id,
          competitionId: COMPETITION_ID,
          operation: 'PAUSE',
          officialName: 'Officer A',
        }),
      ).rejects.toThrow(
        /^The Lane command succeeded, but its audit entry could not be recorded: A voided range interruption cannot be changed$/,
      );
    });
  });

  describe('range commands', () => {
    it('records every Lane outcome, then retries only the Lanes that did not acknowledge', async () => {
      const opened = await open();
      transport.range
        .mockResolvedValueOnce({
          commands: [
            laneResult('pause-timer', [
              { laneId: LANE_A, status: 'done', acknowledgedAt: '2026-08-31T01:00:02.000Z' },
              { laneId: LANE_B, status: 'timeout' },
            ]),
          ],
        })
        .mockResolvedValueOnce({
          commands: [
            laneResult(
              'pause-timer',
              [{ laneId: LANE_B, status: 'done', acknowledgedAt: '2026-08-31T01:00:04.000Z' }],
              COMMAND_B,
            ),
          ],
        });
      const input = {
        caseId: opened.id,
        competitionId: COMPETITION_ID,
        operation: 'PAUSE' as const,
        targetLaneIds: [LANE_A, LANE_B],
        officialName: 'Officer A',
      };

      await expect(service.applyRangeCommand(input)).rejects.toThrow(
        new RegExp(`^The range command was recorded, but 1 Lane\\(s\\) still require retry: ${LANE_B}$`),
      );
      const recorded = await service.applyRangeCommand(input);

      expect(transport.range.mock.calls.map(([call]) => call.laneIds)).toEqual([[LANE_A, LANE_B], [LANE_B]]);
      expect(recorded.commandBatches.map((batch) => batch.outcomes.map((outcome) => outcome.status))).toEqual([
        ['done', 'timeout'],
        ['done'],
      ]);
      expect(entryRows(opened.id)).toEqual([
        {
          type: 'PAUSE_APPLIED',
          occurred_at: NOW.toISOString(),
          statement: `Range STOP acknowledged by all 2 intended Lane(s); per-Lane outcomes are retained in batch ${recorded.commandBatches[1]!.id}.`,
          official_name: 'Officer A',
          rule_reference: 'ISSF 6.10.9 / 6.11.3',
          command_id: recorded.commandBatches[1]!.id,
        },
      ]);
    });

    it('records only audit fields and treats an empty acknowledgement timestamp as missing', async () => {
      const opened = await open();
      transport.range.mockResolvedValue({
        commands: [
          laneResult('pause-timer', [
            {
              laneId: LANE_A,
              status: 'done',
              acknowledgedAt: '',
              warning: 'Operator alert',
              data: { remainingSeconds: 123 },
            },
          ]),
        ],
      });
      const recorded = await service.applyRangeCommand({
        caseId: opened.id,
        competitionId: COMPETITION_ID,
        operation: 'PAUSE',
        targetLaneIds: [LANE_A],
        officialName: 'Officer A',
      });
      expect(recorded.commandBatches[0]!.outcomes).toEqual([
        {
          commandId: COMMAND_A,
          action: 'pause-timer',
          laneId: LANE_A,
          status: 'done',
          acknowledgedAt: null,
          errorCode: null,
          errorMessage: null,
        },
      ]);
    });

    it('resumes the range with the latest recorded grant', async () => {
      const opened = await open();
      await grant(opened.id);
      transport.range.mockResolvedValue({
        commands: [
          laneResult('resume-timer', [{ laneId: LANE_A, status: 'done' }]),
          laneResult('resume-timer', [{ laneId: LANE_B, status: 'done' }], COMMAND_B),
        ],
      });

      const resumed = await service.applyRangeCommand({
        caseId: opened.id,
        competitionId: COMPETITION_ID,
        operation: 'RESUME',
        targetLaneIds: [LANE_A, LANE_B],
        officialName: 'Jury A',
      });

      expect(transport.range).toHaveBeenCalledWith({
        operation: 'RESUME',
        authorizedRemainingSeconds: 300,
        unlimitedSightingShots: false,
        competitionId: COMPETITION_ID,
        laneIds: [LANE_A, LANE_B],
        interruptionId: opened.id,
      });
      expect(resumed.status).toBe('RESUMED');
    });

    it('sends no range command the ledger would not record', async () => {
      const opened = await open();
      const input = {
        caseId: opened.id,
        competitionId: COMPETITION_ID,
        targetLaneIds: [LANE_A, LANE_B],
        officialName: 'Officer A',
      };

      await expect(service.applyRangeCommand({ ...input, operation: 'RESUME' })).rejects.toThrow(
        /^Record the authorized time grant before applying a resume$/,
      );
      await expect(service.applyRangeCommand({ ...input, operation: 'MATCH_RESUME' })).rejects.toThrow(
        /^The Lane timer must be resumed before MATCH fire is resumed$/,
      );
      await expect(
        service.applyRangeCommand({
          ...input,
          competitionId: '99999999-9999-4999-8999-999999999999',
          operation: 'PAUSE',
        }),
      ).rejects.toThrow('is not linked to range interruption');
      expect(transport.range).not.toHaveBeenCalled();
    });

    it('rejects repeated target Lane IDs before sending a command that cannot be recorded', async () => {
      const opened = await open();
      transport.range.mockResolvedValue({
        commands: [laneResult('pause-timer', [{ laneId: LANE_A, status: 'done' }])],
      });
      await expect(
        service.applyRangeCommand({
          caseId: opened.id,
          competitionId: COMPETITION_ID,
          operation: 'PAUSE',
          targetLaneIds: [LANE_A, LANE_A],
          officialName: 'Officer A',
        }),
      ).rejects.toThrow(/^targetLaneIds must be unique$/);
      expect(transport.range).not.toHaveBeenCalled();
      expect(entryRows(opened.id)).toEqual([]);
    });

    it('records nothing when the range command cannot be sent', async () => {
      const opened = await open();
      transport.range.mockRejectedValue(new Error('MQTT broker is not connected'));

      await expect(
        service.applyRangeCommand({
          caseId: opened.id,
          competitionId: COMPETITION_ID,
          operation: 'PAUSE',
          targetLaneIds: [LANE_A, LANE_B],
          officialName: 'Officer A',
        }),
      ).rejects.toThrow(/^MQTT broker is not connected$/);
      expect((await ledger.getById(opened.id)).commandBatches).toEqual([]);
    });

    it('refuses to resend a range command once all intended Lanes have acknowledged it', async () => {
      const opened = await open();
      transport.range.mockResolvedValue({
        commands: [
          laneResult('pause-timer', [
            { laneId: LANE_A, status: 'done', acknowledgedAt: '2026-08-31T01:00:02.000Z' },
            { laneId: LANE_B, status: 'done', acknowledgedAt: '2026-08-31T01:00:02.000Z' },
          ]),
        ],
      });
      const input = {
        caseId: opened.id,
        competitionId: COMPETITION_ID,
        operation: 'PAUSE' as const,
        targetLaneIds: [LANE_A, LANE_B],
        officialName: 'Officer A',
      };

      const [first, second] = await Promise.allSettled([
        service.applyRangeCommand(input),
        service.applyRangeCommand(input),
      ]);

      expect(first.status).toBe('fulfilled');
      expect(second).toMatchObject({ status: 'rejected' });
      expect(second.status === 'rejected' ? (second.reason as Error).message : '').toBe(
        'All intended Lanes have already acknowledged range STOP',
      );
      await expect(service.applyRangeCommand(input)).rejects.toThrow(
        /^All intended Lanes have already acknowledged range STOP$/,
      );
      expect(transport.range).toHaveBeenCalledTimes(1);
    });
  });
});
