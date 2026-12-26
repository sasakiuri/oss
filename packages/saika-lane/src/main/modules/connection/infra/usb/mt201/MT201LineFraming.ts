// SPDX-License-Identifier: Apache-2.0
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { getLogger } from '@/main/shared-infra/logging/createLogger';

/** A partial line is discarded when the next chunk arrives this long after the previous one. */
const PARTIAL_LINE_TIMEOUT_MS = 1000;

/** Unread data beyond this size is discarded and reported. */
const MAX_BUFFER_BYTES = 1024 * 1024;

/**
 * Splits the MT-201 text stream into records, one per LF-terminated line that is not blank.
 * A record keeps its other bytes, such as a CR before the LF; the adapter checks its syntax.
 */
export class MT201LineFraming {
  private buffer = Buffer.alloc(0);
  private lastChunkAt: Date | null = null;

  /** @param manufacturer - Named in the size error. */
  constructor(private readonly manufacturer: string) {}

  /**
   * Adds a chunk that arrived at `receivedAt` and returns the records it completes.
   * @throws USB_PARSE_ERROR when the unread data exceeds 1 MiB; the data is discarded.
   */
  push(chunk: Buffer, receivedAt: Date): Buffer[] {
    if (this.lastChunkAt !== null && receivedAt.getTime() - this.lastChunkAt.getTime() >= PARTIAL_LINE_TIMEOUT_MS) {
      this.clear();
    }

    this.lastChunkAt = receivedAt;
    this.buffer = Buffer.concat([this.buffer, chunk]);

    if (this.buffer.length > MAX_BUFFER_BYTES) {
      this.clear();
      throw ErrorCatalog.createError('USB_PARSE_ERROR', {
        manufacturer: this.manufacturer,
        reason: `Buffer exceeded maximum size (${MAX_BUFFER_BYTES} bytes)`,
      });
    }

    // Lines are split in the UTF-8 decoded text; the unfinished line is kept re-encoded as UTF-8.
    const lines = this.buffer.toString('utf-8').split('\n');

    const logger = getLogger();
    if (logger.isLevelEnabled('debug')) {
      logger.debug('[MT201] Line framing', 'usb', {
        bufferLength: this.buffer.length,
        bufferContent: this.buffer.toString('utf-8').replace(/\r?\n/g, '\\n'),
        linesCount: lines.length,
        parsedLines: lines.map((line) => line.replace(/\r/g, '\\r')),
      });
    }

    this.buffer = Buffer.from(lines.pop() ?? '', 'utf-8');
    return lines.filter((line) => line.trim().length > 0).map((line) => Buffer.from(line, 'utf-8'));
  }

  /** Discards any partial line. */
  clear(): void {
    this.buffer = Buffer.alloc(0);
    this.lastChunkAt = null;
  }
}
