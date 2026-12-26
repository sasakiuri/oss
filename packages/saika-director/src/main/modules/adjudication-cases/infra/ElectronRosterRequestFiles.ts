// SPDX-License-Identifier: Apache-2.0
import { dialog } from 'electron';
import { writeFileAtomic } from '@/main/shared-infra/files/writeFileAtomic';

/** Saves a filed roster request document where the operator chooses. */
export class ElectronRosterRequestFiles {
  /** Returns false when the operator cancels the save dialog. */
  async save(caseId: string, content: Buffer): Promise<boolean> {
    const destination = await dialog.showSaveDialog({
      title: 'Export filed roster request',
      defaultPath: `roster-request-${caseId}.json`,
      filters: [{ name: 'Filed roster request', extensions: ['json'] }],
    });
    if (destination.canceled || !destination.filePath) return false;
    await writeFileAtomic(destination.filePath, content);
    return true;
  }
}
