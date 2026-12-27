// SPDX-License-Identifier: Apache-2.0
import { join } from 'path';

import { resolveDevServerUrl } from '@sasakiuri/saika-platform/dev-server';
import { protectWindow } from '@sasakiuri/saika-platform/window';
import { app, BrowserWindow, type WebContents } from 'electron';

import type { IPrintWindowOpener } from '@/main/modules/report/domain/IPrintWindowOpener';
import { DomainError } from '@/main/shared-infra/errors/DomainError';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { errorMessage } from '@/shared/errors/errorMessage';
import { PrintSettingsSchema, type PrinterDto, type PrintSettingsDto } from '@/shared/ipc/contracts';
import { PRINT_WINDOW_ARGUMENT } from '@/shared/ipc/contracts/report.contract';

interface PrintJob {
  window: BrowserWindow;
  ready: () => void;
  fail: (error: Error) => void;
}

/** Owns preview windows and sends rendered score sheets to the saved printer. */
export class PrintWindowService implements IPrintWindowOpener {
  private printWindow: { window: BrowserWindow; sessionId: string } | null = null;
  private job: PrintJob | null = null;

  constructor(
    private readonly preloadPath: string,
    private readonly rendererDir: string,
    private readonly getPrintSettings: () => PrintSettingsDto = () => PrintSettingsSchema.parse({}),
  ) {}

  contextFor(sender: WebContents): { sessionId: string; direct: boolean } | null {
    const current = this.printWindow;
    if (!current || current.window.isDestroyed() || current.window.webContents !== sender) return null;
    return { sessionId: current.sessionId, direct: this.job?.window === current.window };
  }

  async listPrinters(): Promise<PrinterDto[]> {
    const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
    if (!window) throw ErrorCatalog.createError('PRINTER_UNAVAILABLE');
    const printers = await window.webContents.getPrintersAsync();
    return printers.map(({ name, displayName }) => ({ name, displayName }));
  }

  markReady(senderId: number, error?: string): void {
    if (!this.job || this.job.window.webContents.id !== senderId) return;
    if (error !== undefined) {
      this.job.fail(ErrorCatalog.createError('PRINT_FAILED', { reason: error }));
    } else {
      this.job.ready();
    }
  }

  async open(sessionId: string): Promise<void> {
    if (this.job) throw ErrorCatalog.createError('PRINT_IN_PROGRESS');
    const settings = PrintSettingsSchema.parse(this.getPrintSettings());
    const direct = settings.deviceName !== '';

    const previous = this.printWindow?.window;
    if (previous && !previous.isDestroyed()) previous.close();
    const window = this.createWindow(direct);
    this.printWindow = { window, sessionId };
    window.on('closed', () => {
      if (this.printWindow?.window === window) this.printWindow = null;
    });

    if (!direct) {
      try {
        await this.load(window, { sessionId });
      } catch (error) {
        if (!window.isDestroyed()) window.destroy();
        throw error;
      }
      return;
    }

    let ready!: () => void;
    let fail!: (error: Error) => void;
    const rendered = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const failed = new Promise<never>((_, reject) => {
      fail = reject;
    });
    const job: PrintJob = { window, ready, fail };
    this.job = job;
    const timeout = setTimeout(
      () =>
        fail(
          ErrorCatalog.createError('PRINT_FAILED', {
            reason: 'The print job timed out. Check the printer queue before trying again.',
          }),
        ),
      60_000,
    );
    window.on('closed', () => fail(ErrorCatalog.createError('PRINT_FAILED', { reason: 'The print window closed.' })));
    window.webContents.on('render-process-gone', () =>
      fail(
        ErrorCatalog.createError('PRINT_FAILED', {
          reason: 'The print renderer stopped.',
        }),
      ),
    );

    const print = async () => {
      await Promise.all([
        this.load(window, {
          sessionId,
          autoPrint: 'true',
          pageSize: settings.pageSize,
          landscape: String(settings.landscape),
        }),
        rendered,
      ]);
      if (this.job !== job) return;
      const printers = await window.webContents.getPrintersAsync();
      if (this.job !== job) return;
      if (!printers.some((printer) => printer.name === settings.deviceName)) {
        throw ErrorCatalog.createError('PRINTER_UNAVAILABLE');
      }
      await new Promise<void>((resolve, reject) => {
        window.webContents.print(
          {
            ...settings,
            silent: true,
            printBackground: true,
            margins: { marginType: 'custom', top: 38, bottom: 38, left: 38, right: 38 },
          },
          (success, reason) => {
            if (success) resolve();
            else
              reject(ErrorCatalog.createError('PRINT_FAILED', { reason: reason || 'The printer rejected the job.' }));
          },
        );
      });
    };

    try {
      await Promise.race([print(), failed]);
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw ErrorCatalog.createError('PRINT_FAILED', {
        reason: errorMessage(error),
      });
    } finally {
      clearTimeout(timeout);
      this.job = null;
      ready();
      if (!window.isDestroyed()) window.destroy();
    }
  }

  private createWindow(direct: boolean): BrowserWindow {
    const window = new BrowserWindow({
      width: 800,
      height: 1000,
      title: 'Score Sheet',
      show: !direct,
      webPreferences: {
        preload: this.preloadPath,
        additionalArguments: [PRINT_WINDOW_ARGUMENT],
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    protectWindow(window);
    return window;
  }

  private async load(window: BrowserWindow, query: Record<string, string>): Promise<void> {
    const devServer = resolveDevServerUrl(app.isPackaged, process.env.VITE_DEV_SERVER_URL);
    if (devServer) {
      await window.loadURL(`${devServer}print.html?${new URLSearchParams(query)}`);
    } else {
      await window.loadFile(join(this.rendererDir, 'print.html'), { query });
    }
  }
}
