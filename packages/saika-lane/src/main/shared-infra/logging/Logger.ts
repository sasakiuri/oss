// SPDX-License-Identifier: Apache-2.0
import { close, open, write, writev } from 'node:fs';
import { devNull } from 'node:os';
import path from 'node:path';

import { openPrivateLog, privateLogSize } from '@sasakiuri/saika-platform/private-log';
import { app } from 'electron';
import winston, { format } from 'winston';

// Winston passes these options to fs.createWriteStream on every open, including rotations.
const logFiles = {
  close,
  write,
  writev,
  open(file: string, _flags: string, _mode: number, callback: (error: Error | null, fd?: number) => void) {
    try {
      process.nextTick(callback, null, openPrivateLog(file));
    } catch {
      // A rejected rotation must still drain Winston's pending stream.
      open(devNull, 'a', callback);
    }
  },
};

function fileTransports() {
  let directory: string;
  try {
    const override = app.isPackaged === false && process.env.LOGS_DIR;
    directory = override || path.join(app.getPath('userData'), 'logs');
  } catch {
    return [];
  }
  return ['error', 'combined'].flatMap((name) => {
    const filename = path.join(directory, name + '.log');
    try {
      // Refuse redirected destinations before Winston can rotate or remove files there.
      privateLogSize(filename);
      return [
        new winston.transports.File({
          filename,
          level: name === 'error' ? 'error' : undefined,
          maxsize: 5242880,
          maxFiles: 5,
          options: { flags: 'a', mode: 0o600, fs: logFiles },
        }),
      ];
    } catch {
      return [];
    }
  });
}

/**
 * Logger
 *
 * Logging functionality using Winston.
 * Singleton logger used throughout the application.
 */
export class Logger {
  private static instance: winston.Logger | null = null;

  /**
   * Get the Logger instance (singleton)
   *
   * @returns Winston logger instance
   */
  static getInstance(): winston.Logger {
    if (!Logger.instance) {
      Logger.instance = Logger.createLogger();
    }
    return Logger.instance;
  }

  /**
   * Create a Winston logger
   *
   * @returns Winston logger instance
   */
  private static readonly VALID_LOG_LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'] as const;

  private static createLogger(): winston.Logger {
    const files = fileTransports();
    const envLogLevel = process.env.LOG_LEVEL;
    const logLevel =
      envLogLevel && (Logger.VALID_LOG_LEVELS as readonly string[]).includes(envLogLevel) ? envLogLevel : 'info';

    const logger = winston.createLogger({
      level: logLevel,
      format: format.combine(
        format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
        format.errors({ stack: true }),
        format.splat(),
        format.json(),
      ),
      defaultMeta: { service: 'saika-lane' },
      // Winston would buffer indefinitely with no transports. Discard diagnostics if neither file is safe.
      transports: files.length ? files : [new winston.transports.Console({ silent: true })],
    });
    logger.on('error', (_error: Error, transport?: winston.transport) => {
      // Winston can also fail during its metadata check before calling the open hook.
      if (transport) logger.remove(transport);
      if (logger.transports.length === 0) logger.add(new winston.transports.Console({ silent: true }));
    });
    return logger;
  }

  /**
   * Add console output for the development environment
   */
  static addConsoleTransport(): void {
    if (process.env.NODE_ENV !== 'production') {
      Logger.getInstance().add(
        new winston.transports.Console({
          format: format.combine(format.colorize(), format.simple()),
        }),
      );
    }
  }

  /**
   * Reset the instance for testing
   * @internal
   */
  static resetInstance(): void {
    if (Logger.instance) {
      Logger.instance.close();
      Logger.instance = null;
    }
  }
}
