// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ScoreDiscrepancyRecord } from '@/main/modules/session/domain/IScoreDiscrepancyLogger';
import { CsvScoreDiscrepancyLogger } from '@/main/modules/session/infra/CsvScoreDiscrepancyLogger';

const mockApp = vi.hoisted(() => ({
  isPackaged: false,
  getPath: vi.fn().mockReturnValue('/mock/userData'),
}));

vi.mock('electron', () => ({
  app: mockApp,
}));

const HEADER = 'timestamp,sessionId,discipline,mode,deviceScore,appScore,diff,distance,x,y';

function createRecord(overrides?: Partial<ScoreDiscrepancyRecord>): ScoreDiscrepancyRecord {
  return {
    timestamp: new Date('2026-02-19T10:30:00.000Z'),
    sessionId: 'session-001',
    discipline: 'AR60',
    mode: 'sighting',
    deviceScore: 105,
    appScore: 103,
    diff: 2,
    distance: 4.123,
    x: 1.234,
    y: -2.567,
    ...overrides,
  };
}

describe('CsvScoreDiscrepancyLogger', () => {
  let directory: string;
  let logs: string;
  let file: string;
  const originalLogsDir = process.env.LOGS_DIR;

  beforeEach(() => {
    vi.clearAllMocks();
    directory = fs.mkdtempSync(path.join(tmpdir(), 'saika-csv-'));
    mockApp.getPath.mockReturnValue(directory);
    logs = path.join(directory, 'logs');
    file = path.join(logs, 'score-discrepancy.csv');
    mockApp.isPackaged = false;
    delete process.env.LOGS_DIR;
  });

  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true });
    if (originalLogsDir === undefined) {
      delete process.env.LOGS_DIR;
    } else {
      process.env.LOGS_DIR = originalLogsDir;
    }
  });

  it.skipIf(process.platform === 'win32')('creates a private log directory when missing', () => {
    new CsvScoreDiscrepancyLogger(logs).log(createRecord());
    expect(fs.statSync(logs).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('writes a single header on first use, including an existing empty file', () => {
    fs.mkdirSync(logs);
    fs.writeFileSync(file, '');
    const logger = new CsvScoreDiscrepancyLogger(logs);
    logger.log(createRecord());
    logger.log(createRecord());
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    expect(lines[0]).toBe(HEADER);
    expect(lines.filter((line) => line === HEADER)).toHaveLength(1);
    expect(lines).toHaveLength(3);
  });

  it('appends data lines with correct formatting without repeating an existing header', () => {
    fs.mkdirSync(logs);
    fs.writeFileSync(file, HEADER + '\n');
    new CsvScoreDiscrepancyLogger(logs).log(createRecord());
    const expectedLine = '2026-02-19T10:30:00.000Z,session-001,AR60,sighting,10.5,10.3,0.2,4.123,1.234,-2.567\n';
    expect(fs.readFileSync(file, 'utf8')).toBe(HEADER + '\n' + expectedLine);
  });

  it('keeps text fields in one cell without interpreting spreadsheet formulas', () => {
    const record = createRecord({ sessionId: ' =3+4', discipline: 'Air, "rifle"', mode: '@mode' });
    new CsvScoreDiscrepancyLogger(logs).log(record);
    expect(fs.readFileSync(file, 'utf8')).toContain(',\' =3+4,"Air, ""rifle""",\'@mode,10.5');
  });

  it('preserves full-width and invisible prefixes as text without changing negative numbers', () => {
    const record = createRecord({ sessionId: '\u200B=1', discipline: '\u3000＋2', mode: '\t－3' });
    new CsvScoreDiscrepancyLogger(logs).log(record);
    expect(fs.readFileSync(file, 'utf8')).toContain(",'\u200B=1,'\u3000＋2,'\t－3,10.5,10.3,0.2,4.123,1.234,-2.567");
  });

  it('never appends via a second name for another file', () => {
    fs.mkdirSync(logs);
    const target = path.join(directory, 'unrelated');
    fs.writeFileSync(target, 'original');
    fs.linkSync(target, file);
    expect(() => new CsvScoreDiscrepancyLogger(logs).log(createRecord())).toThrow();
    expect(fs.readFileSync(target, 'utf8')).toBe('original');
  });

  it('produces correct CSV format with proper decimal places', () => {
    const logger = new CsvScoreDiscrepancyLogger(logs);
    logger.log(
      createRecord({
        deviceScore: 90,
        appScore: 80,
        diff: 10,
        distance: 5.0,
        x: 0.0,
        y: 0.0,
      }),
    );

    const appendCall = fs.readFileSync(file, 'utf8').split('\n')[1]!;
    const fields = appendCall.trim().split(',');

    // scores: 1 decimal
    expect(fields[4]).toBe('9.0');
    expect(fields[5]).toBe('8.0');
    // diff: 1 decimal
    expect(fields[6]).toBe('1.0');
    // distance: 3 decimals
    expect(fields[7]).toBe('5.000');
    // x, y: 3 decimals
    expect(fields[8]).toBe('0.000');
    expect(fields[9]).toBe('0.000');
  });

  it('uses a directory supplied by the caller', () => {
    const customDir = path.join(directory, 'custom');
    new CsvScoreDiscrepancyLogger(customDir).log(createRecord());
    expect(fs.existsSync(path.join(customDir, 'score-discrepancy.csv'))).toBe(true);
  });

  it('uses LOGS_DIR when unpackaged', () => {
    process.env.LOGS_DIR = path.join(directory, 'override');
    new CsvScoreDiscrepancyLogger().log(createRecord());
    expect(fs.existsSync(path.join(process.env.LOGS_DIR, 'score-discrepancy.csv'))).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('ignores LOGS_DIR when packaged and writes under userData/logs', () => {
    mockApp.isPackaged = true;
    process.env.LOGS_DIR = path.join(directory, 'override');
    new CsvScoreDiscrepancyLogger().log(createRecord());
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.existsSync(process.env.LOGS_DIR)).toBe(false);
  });
});
