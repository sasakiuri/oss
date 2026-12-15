import { basename, isAbsolute } from 'node:path';

import type { SelectedEstBackupRecordFile } from '@/main/modules/est-backup-verification';

import type { EstBackupAdapterReference } from '../application/EstBackupCapturePersistence';
import type { IEstBackupFeedSelector } from '../application/EstBackupCaptureService';

/** How backup record files are chosen and read; the EST backup verification adapters provide both. */
export interface EstBackupRecordFiles {
  choosePath(extensions: readonly string[]): Promise<string | null>;
  read(path: string): Promise<SelectedEstBackupRecordFile>;
}

export class ElectronEstBackupFeedSelector implements IEstBackupFeedSelector {
  constructor(private readonly files: EstBackupRecordFiles) {}

  async choose(extensions: readonly string[]) {
    const path = await this.files.choosePath(extensions);
    return path ? this.restore({ adapter: 'FILE_V1', options: { path } }) : null;
  }
  async restore(reference: EstBackupAdapterReference) {
    const path = reference.options.path;
    if (reference.adapter !== 'FILE_V1' || typeof path !== 'string' || !isAbsolute(path) || path.includes('\0'))
      throw new Error('The saved backup file reference is not supported; choose the source again');
    return { label: basename(path), reference, read: () => this.files.read(path) };
  }
}
