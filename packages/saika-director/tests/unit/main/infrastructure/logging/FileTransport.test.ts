import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { FileTransport } from '@/main/infrastructure/logging/FileTransport';

describe('FileTransport', () => {
  const temporaryDirectories: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const directory of temporaryDirectories.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  function fixture() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'saika-director-log-test-'));
    temporaryDirectories.push(directory);
    const transport = new FileTransport({ logDirectory: directory });
    transport.write('info', 'first', []);
    transport.flush();
    const file = path.join(directory, fs.readdirSync(directory)[0]!);
    return { directory, transport, file };
  }

  it.skipIf(process.platform === 'win32')('keeps both new and existing logs private', () => {
    const { file, transport } = fixture();
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    fs.chmodSync(file, 0o644);
    transport.write('info', 'second', []);
    transport.flush();
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('does not write through aliases when the log is replaced between flushes', () => {
    const { directory, file, transport } = fixture();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const original = path.join(directory, 'unrelated');
    fs.writeFileSync(original, 'original');
    fs.unlinkSync(file);
    fs.linkSync(original, file);
    transport.write('info', 'private', []);
    transport.flush();
    expect(fs.readFileSync(original, 'utf8')).toBe('original');
  });

  it('keeps control characters in messages from creating extra log entries', () => {
    const { file, transport } = fixture();
    transport.write('info', 'operator\r\nnext', ['other\nvalue']);
    transport.flush();
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('operator\\r\\nnext other\\nvalue');
  });

  it('omits an oversized message and leaves room for the next entry', () => {
    const { file, transport } = fixture();
    transport.write('info', '\u5927'.repeat(400_000), []);
    transport.write('info', 'subsequent', []);
    transport.flush();
    const contents = fs.readFileSync(file, 'utf8');
    expect(contents).not.toContain('\u5927');
    expect(contents).toContain('Oversized');
    expect(contents).toContain('subsequent');
  });

  it('only cleans up files named by the log rotation policy', () => {
    const { directory, transport } = fixture();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const other = path.join(directory, 'app-archive.log');
    fs.writeFileSync(other, 'keep');
    fs.utimesSync(other, 0, 0);
    for (let i = 10; i <= 22; i++) fs.writeFileSync(path.join(directory, 'app-2024-01-' + i + '.log'), 'older');
    transport.write('info', 'trigger cleanup', []);
    transport.flush();
    expect(fs.readFileSync(other, 'utf8')).toBe('keep');
    expect(fs.readdirSync(directory)).toHaveLength(11);
  });

  it('bounds buffered logs across a persistent write failure and resumes after recovery', () => {
    const { file, transport } = fixture();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fs.unlinkSync(file);
    fs.mkdirSync(file);
    for (let i = 0; i < 20; i++) {
      transport.write('info', 'x'.repeat(100_000), []);
      transport.flush();
    }
    fs.rmdirSync(file);
    transport.write('info', 'recovered', []);
    transport.flush();
    expect(fs.statSync(file).size).toBeLessThanOrEqual(1024 * 1024);
    expect(fs.readFileSync(file, 'utf8')).toContain('recovered');
  });

  it('durably writes buffered entries before flush returns', () => {
    const logDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'saika-director-logs-'));
    temporaryDirectories.push(logDirectory);
    const transport = new FileTransport({ logDirectory });
    vi.spyOn(fs, 'appendFile').mockImplementation(() => undefined);

    transport.write('INFO', '[INFO] [Test] final entry', []);
    transport.flush();

    const logFile = fs.readdirSync(logDirectory).find((file) => file.endsWith('.log'));
    expect(logFile).toBeDefined();
    expect(fs.readFileSync(path.join(logDirectory, logFile!), 'utf8')).toContain('[INFO] [Test] final entry');
  });
});
