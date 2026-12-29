// SPDX-License-Identifier: Apache-2.0
import { once } from 'node:events';
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { app } from 'electron';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Logger } from '@/main/shared-infra/logging/Logger';

const paths = vi.hoisted(() => ({ userData: '' }));

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: vi.fn(() => paths.userData) },
}));

const ENV_NAMES = ['LOG_LEVEL', 'LOGS_DIR', 'NODE_ENV'] as const;

describe('Logger', () => {
  const originalEnv = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));

  beforeAll(() => {
    paths.userData = mkdtempSync(join(tmpdir(), 'saika-lane-logger-'));
  });

  afterAll(() => {
    rmSync(paths.userData, { recursive: true, force: true });
  });

  beforeEach(() => {
    Logger.resetInstance();
    // Keep log files inside the temporary user-data directory.
    delete process.env.LOGS_DIR;
  });

  afterEach(() => {
    Logger.resetInstance();
    for (const name of ENV_NAMES) {
      // Assigning undefined would store the string "undefined".
      if (originalEnv[name] === undefined) delete process.env[name];
      else process.env[name] = originalEnv[name];
    }
  });

  describe('getInstance', () => {
    function prepareRotation() {
      const dir = mkdtempSync(join(paths.userData, 'rotate-'));
      process.env.LOGS_DIR = dir;
      const full = join(dir, 'combined.log');
      writeFileSync(full, '');
      truncateSync(full, 5 * 1024 * 1024);
      return dir;
    }

    it.skipIf(process.platform === 'win32')('keeps new log files private after rotation', async () => {
      const dir = prepareRotation();
      const rotated = join(dir, 'combined1.log');
      Logger.getInstance().info('new record');
      await vi.waitFor(() => expect(readFileSync(rotated, 'utf8')).toContain('new record'));
      expect(statSync(rotated).mode & 0o777).toBe(0o600);
    });

    it.skipIf(process.platform === 'win32')(
      'drains a blocked rotation without following the destination link',
      async () => {
        const dir = prepareRotation();
        const target = join(dir, 'other');
        writeFileSync(target, 'preserve');
        symlinkSync(target, join(dir, 'combined1.log'));
        const logger = Logger.getInstance();
        const ready = Promise.all(logger.transports.map((transport) => once(transport, 'open')));
        logger.error('after rotation');
        await ready;
        await vi.waitFor(() => expect(readFileSync(join(dir, 'error.log'), 'utf8')).toContain('after rotation'));
        expect(readFileSync(target, 'utf8')).toBe('preserve');
      },
    );

    it.skipIf(process.platform === 'win32')('disables a failed rotation when metadata cannot be read', async () => {
      const dir = prepareRotation();
      symlinkSync('combined1.log', join(dir, 'combined1.log'));
      const logger = Logger.getInstance();
      logger.error('other log still active');
      await vi.waitFor(() => expect(logger.transports).toHaveLength(1));
      await vi.waitFor(() => expect(readFileSync(join(dir, 'error.log'), 'utf8')).toContain('other log still active'));
    });

    it('discards diagnostics when the private log directory cannot be resolved', () => {
      vi.mocked(app.getPath).mockImplementationOnce(() => {
        throw new Error('user data unavailable');
      });
      const logger = Logger.getInstance();
      expect(logger.transports).toMatchObject([{ silent: true }]);
      expect(() => logger.error('test diagnostic')).not.toThrow();
    });

    it('never appends to a linked log and keeps the other transport working', async () => {
      const dir = mkdtempSync(join(paths.userData, 'linked-'));
      process.env.LOGS_DIR = dir;
      const target = join(dir, 'unrelated');
      writeFileSync(target, 'original');
      linkSync(target, join(dir, 'error.log'));
      Logger.getInstance().error('test diagnostic');
      await vi.waitFor(() => expect(readFileSync(join(dir, 'combined.log'), 'utf8')).toContain('test diagnostic'));
      expect(readFileSync(target, 'utf8')).toBe('original');
    });

    it.skipIf(process.platform === 'win32')('restricts both legacy and newly created log files', async () => {
      const dir = mkdtempSync(join(paths.userData, 'private-'));
      process.env.LOGS_DIR = dir;
      const file = join(dir, 'combined.log');
      writeFileSync(file, 'legacy\n');
      chmodSync(file, 0o644);
      Logger.getInstance().error('written');
      await vi.waitFor(() => expect(readFileSync(file, 'utf8')).toContain('written'));
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, 'error.log')).mode & 0o777).toBe(0o600);
    });

    it('should return a winston logger instance', () => {
      const logger = Logger.getInstance();

      expect(logger).toBeDefined();
      expect(typeof logger.info).toBe('function');
      expect(typeof logger.error).toBe('function');
      expect(typeof logger.warn).toBe('function');
      expect(typeof logger.debug).toBe('function');
    });

    it('should return the same instance on multiple calls (singleton)', () => {
      const logger1 = Logger.getInstance();
      const logger2 = Logger.getInstance();

      expect(logger1).toBe(logger2);
    });

    it('should use LOG_LEVEL env var for log level', () => {
      process.env.LOG_LEVEL = 'debug';
      const logger = Logger.getInstance();

      expect(logger.level).toBe('debug');
    });

    it('should default to info level when LOG_LEVEL is not set', () => {
      delete process.env.LOG_LEVEL;
      const logger = Logger.getInstance();

      expect(logger.level).toBe('info');
    });

    it('should set defaultMeta with service name', () => {
      const logger = Logger.getInstance();

      expect(logger.defaultMeta).toEqual({ service: 'saika-lane' });
    });
  });

  describe('resetInstance', () => {
    it('should clear the singleton instance', () => {
      const logger1 = Logger.getInstance();
      Logger.resetInstance();
      const logger2 = Logger.getInstance();

      expect(logger1).not.toBe(logger2);
    });
  });

  describe('addConsoleTransport', () => {
    it('should add console transport in non-production environment', () => {
      process.env.NODE_ENV = 'development';
      const logger = Logger.getInstance();
      const initialTransportCount = logger.transports.length;

      Logger.addConsoleTransport();

      expect(logger.transports.length).toBe(initialTransportCount + 1);
    });

    it('should not add console transport in production environment', () => {
      process.env.NODE_ENV = 'production';
      const logger = Logger.getInstance();
      const initialTransportCount = logger.transports.length;

      Logger.addConsoleTransport();

      expect(logger.transports.length).toBe(initialTransportCount);
    });
  });
});
