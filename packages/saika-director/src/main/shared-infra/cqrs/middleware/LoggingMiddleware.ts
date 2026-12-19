/** Logs command and query start, completion, and failure. */

import type { DispatchKind, DispatchMiddleware } from '../DispatchBus';
import { Logger } from '@/shared/logging';

const logger = Logger.create('CQRS');

export class LoggingMiddleware implements DispatchMiddleware {
  constructor(private readonly kind: DispatchKind) {}

  async execute<R>(name: string, _input: unknown, next: () => Promise<R>): Promise<R> {
    const start = performance.now();
    logger.debug(`[${this.kind}:${name}] start`);
    try {
      const result = await next();
      logger.debug(`[${this.kind}:${name}] done (${(performance.now() - start).toFixed(1)}ms)`);
      return result;
    } catch (err) {
      logger.error(`[${this.kind}:${name}] failed`);
      throw err;
    }
  }
}
