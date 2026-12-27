// SPDX-License-Identifier: Apache-2.0
import { getLogger } from '@/main/shared-infra/logging/createLogger';

import type { CommandMiddleware } from '../CommandBus';
import type { QueryMiddleware } from '../QueryBus';

async function logDispatch<R>(label: string, next: () => Promise<R>): Promise<R> {
  const logger = getLogger();
  const start = performance.now();
  logger.debug(`${label} start`, 'cqrs');
  try {
    const result = await next();
    logger.debug(`${label} done (${(performance.now() - start).toFixed(1)}ms)`, 'cqrs');
    return result;
  } catch (err) {
    logger.error(`${label} failed`, 'cqrs', err instanceof Error ? { error: err.stack } : { error: String(err) });
    throw err;
  }
}

export class CommandLoggingMiddleware implements CommandMiddleware {
  execute<R>(name: string, _cmd: unknown, next: () => Promise<R>): Promise<R> {
    return logDispatch(`[Command:${name}]`, next);
  }
}

export class QueryLoggingMiddleware implements QueryMiddleware {
  execute<R>(name: string, _query: unknown, next: () => Promise<R>): Promise<R> {
    return logDispatch(`[Query:${name}]`, next);
  }
}
