// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { basename } from 'node:path';

import { BrowserWindow, dialog } from 'electron';

import { writeFileAtomic, type FileCommitGuard } from '@/main/shared-infra/files/writeFileAtomic';

import {
  ResultsBookPdfRenderError,
  type IResultsBookDocumentExporter,
  type ResultsBookDocumentFormat,
  type ResultsBookExportResult,
} from '../application/IResultsBookDocumentExporter';
import { resultsBookJson, type ResultsBookDocument } from '../domain/publicResultsBookContent';
import { renderResultsBookHtml } from '../domain/renderResultsBookHtml';

/** The save dialog and file mode of each format; a JSON book is the Official edition other systems read. */
const saveOptions: Record<ResultsBookDocumentFormat, { title: string; filterName: string; mode?: number }> = {
  JSON: { title: 'Export Official Results Book', filterName: 'Saika Official Results Book', mode: 0o666 },
  HTML: { title: 'Export Results Book HTML', filterName: 'Results Book HTML' },
  PDF: { title: 'Export Results Book PDF', filterName: 'Results Book PDF' },
};

const printOptions = {
  pageSize: 'A4',
  printBackground: true,
  preferCSSPageSize: true,
  displayHeaderFooter: true,
  headerTemplate: '<span></span>',
  footerTemplate:
    '<div style="font-size:9px;text-align:center;width:100%"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
} as const;

export class ElectronResultsBookDocumentExporter implements IResultsBookDocumentExporter {
  async renderPdf(document: ResultsBookDocument) {
    const bytes = await renderPdf(renderResultsBookHtml(document));
    const rendererDigest = createHash('sha256')
      .update(JSON.stringify(['saika-results-book-pdf-v3', process.versions.chrome, printOptions]))
      .digest('hex');
    return { bytes, rendererDigest };
  }

  savePdf(bytes: Buffer, suggestedName: string, commit?: FileCommitGuard): Promise<ResultsBookExportResult> {
    return this.save('PDF', suggestedName, () => bytes, commit);
  }

  async export(
    document: ResultsBookDocument,
    format: ResultsBookDocumentFormat,
    suggestedName: string,
    commit?: FileCommitGuard,
  ): Promise<ResultsBookExportResult> {
    return this.save(
      format,
      suggestedName,
      () => {
        if (format === 'JSON') return Buffer.from(resultsBookJson(document), 'utf8');
        const html = renderResultsBookHtml(document);
        return format === 'HTML' ? Buffer.from(html, 'utf8') : renderPdf(html);
      },
      commit,
    );
  }

  private async save(
    format: ResultsBookDocumentFormat,
    suggestedName: string,
    contentForFile: () => Buffer | Promise<Buffer>,
    commit?: FileCommitGuard,
  ): Promise<ResultsBookExportResult> {
    const options = saveOptions[format];
    const destination = await dialog.showSaveDialog({
      title: options.title,
      defaultPath: suggestedName,
      filters: [{ name: options.filterName, extensions: [format.toLowerCase()] }],
    });
    if (destination.canceled || !destination.filePath) return { status: 'CANCELLED' };
    const content = await contentForFile();
    await writeFileAtomic(destination.filePath, content, options.mode, commit);
    return {
      status: 'COMPLETED',
      path: destination.filePath,
      fileName: basename(destination.filePath),
      sizeBytes: content.byteLength,
      sha256: createHash('sha256').update(content).digest('hex'),
    };
  }
}

async function renderPdf(html: string): Promise<Buffer> {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      javascript: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  try {
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return await window.webContents.printToPDF(printOptions);
  } catch (error) {
    throw new ResultsBookPdfRenderError(error);
  } finally {
    window.destroy();
  }
}
