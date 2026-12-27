// SPDX-License-Identifier: Apache-2.0
import { constants } from 'node:fs';
import { copyFile, lstat, mkdtemp, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

import { NsisUpdater } from 'electron-updater';

import { verifyStagedUpdate } from './verifyStagedUpdate';

/** Saika ships standalone NSIS installers. Only an explicit restart may run a verified installer. */
export class SafeNsisUpdater extends NsisUpdater {
  override disableWebInstaller = true;
  private staging = false;
  private verifiedPath: string | null = null;

  // BaseUpdater.install and NsisUpdater.doInstall both consult this getter synchronously.
  protected override get installerPath(): string | null {
    return this.verifiedPath;
  }

  override async quitAndInstall(isSilent = false, isForceRunAfter = false): Promise<void> {
    if (this.staging || this.quitAndInstallCalled) throw new Error('A Windows update is already being installed.');
    const helper = this.downloadedUpdateHelper;
    const source = helper?.file;
    const metadata = helper?.downloadedFileInfo;
    const digest = metadata?.sha512;
    if (!source || !isAbsolute(source) || !/\.exe$/i.test(source) || !digest || helper.packageFile != null)
      throw new Error('A verified standalone Windows installer is required.');

    this.staging = true;
    let directory: string | undefined;
    try {
      const pending = dirname(source);
      const file = await lstat(source);
      if (!file.isFile() || file.nlink !== 1 || !(await lstat(pending)).isDirectory())
        throw new Error('Expected a regular Windows installer in the update cache.');
      directory = await mkdtemp(join(pending, '.saika-update-'));
      const staged = join(directory, 'installer.exe');
      await copyFile(source, staged, constants.COPYFILE_EXCL);
      await verifyStagedUpdate(staged, digest);
      if (
        this.downloadedUpdateHelper !== helper ||
        helper.file !== source ||
        helper.downloadedFileInfo !== metadata ||
        helper.packageFile != null
      )
        throw new Error('The active Windows download changed during verification.');
      this.verifiedPath = staged;
      super.quitAndInstall(isSilent, isForceRunAfter);
    } finally {
      this.verifiedPath = null;
      this.staging = false;
      // NSIS can still need the executable for elevation after the app exits. A successful
      // handoff stays in electron-updater's pending cache until the next cache cleanup.
      if (directory && !this.quitAndInstallCalled)
        await rm(directory, { recursive: true, force: true }).catch((error) =>
          this._logger.warn(`Could not remove the staged Windows update: ${String(error)}`),
        );
    }
  }
}
