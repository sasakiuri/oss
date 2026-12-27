// SPDX-License-Identifier: Apache-2.0
import path from 'path';

import { appendPrivateLog } from '@sasakiuri/saika-platform/private-log';
import { app } from 'electron';

import type { IScoreDiscrepancyLogger, ScoreDiscrepancyRecord } from '../domain/IScoreDiscrepancyLogger';

const HEADER = 'timestamp,sessionId,discipline,mode,deviceScore,appScore,diff,distance,x,y';

/** Quote CSV syntax and keep text cells inert when a diagnostic file is opened in a spreadsheet. */
function textCell(value: string): string {
  // Check full-width signs and leading invisible characters without modifying the original text.
  const text = /^[\p{Z}\p{Cc}\p{Cf}]*[=+@-]/u.test(value.normalize('NFKC')) ? "'" + value : value;
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export class CsvScoreDiscrepancyLogger implements IScoreDiscrepancyLogger {
  private readonly filePath: string;

  constructor(logsDir?: string) {
    const envLogsDir = app.isPackaged === false ? process.env.LOGS_DIR || undefined : undefined;
    const dir = logsDir ?? envLogsDir ?? path.join(app.getPath('userData'), 'logs');
    this.filePath = path.join(dir, 'score-discrepancy.csv');
  }

  log(record: ScoreDiscrepancyRecord): void {
    const line = [
      record.timestamp.toISOString(),
      textCell(record.sessionId),
      textCell(record.discipline),
      textCell(record.mode),
      (record.deviceScore / 10).toFixed(1),
      (record.appScore / 10).toFixed(1),
      (record.diff / 10).toFixed(1),
      record.distance.toFixed(3),
      record.x.toFixed(3),
      record.y.toFixed(3),
    ].join(',');

    appendPrivateLog(this.filePath, line + '\n', HEADER + '\n');
  }
}
