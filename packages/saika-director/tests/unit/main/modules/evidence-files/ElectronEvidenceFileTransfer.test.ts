// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }));
vi.mock('electron', () => ({ dialog }));

import { ElectronEvidenceFileTransfer } from '@/main/modules/evidence-files/infra/ElectronEvidenceFileTransfer';

describe('ElectronEvidenceFileTransfer.saveCopy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'saika-evidence-copy-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('replaces the chosen file with the verified bytes and leaves no temporary file', async () => {
    const destination = join(dir, 'copy.pdf');
    writeFileSync(destination, 'previous');
    dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: destination });
    await expect(new ElectronEvidenceFileTransfer().saveCopy('../original.pdf', Buffer.from('verified'))).resolves.toBe(
      true,
    );
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'original.pdf' }));
    expect(readFileSync(destination, 'utf8')).toBe('verified');
    expect(readdirSync(dir)).toEqual(['copy.pdf']);
  });

  it('writes nothing when the save dialog is cancelled', async () => {
    dialog.showSaveDialog.mockResolvedValue({ canceled: true, filePath: undefined });
    await expect(new ElectronEvidenceFileTransfer().saveCopy('original.pdf', Buffer.from('x'))).resolves.toBe(false);
  });
});
