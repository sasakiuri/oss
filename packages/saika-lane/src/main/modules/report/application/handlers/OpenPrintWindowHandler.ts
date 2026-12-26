// SPDX-License-Identifier: Apache-2.0
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { IPrintWindowOpener } from '@/main/modules/report/domain/IPrintWindowOpener';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { CommandHandler } from '@/main/shared-infra/cqrs';
import { DomainError } from '@/main/shared-infra/errors/DomainError';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';

import type { OpenPrintWindowInput } from '../tokens';

/**
 * createOpenPrintWindowHandler (print window display handler factory)
 *
 * @param printWindowService - Print window service
 * @param sessionRepository - Session repository
 * @param competitionRepository - Competition repository
 * @returns CommandHandler
 */
export function createOpenPrintWindowHandler(
  printWindowService: IPrintWindowOpener,
  sessionRepository: ISessionRepository,
  competitionRepository: ICompetitionRepository,
): CommandHandler<OpenPrintWindowInput> {
  return async (input) => {
    try {
      const activeCompetition = await competitionRepository.findActive();
      const activeSession = activeCompetition ? null : await sessionRepository.findActive();
      const sessionId = activeCompetition?.sessionId ?? activeSession?.id ?? input.sessionId;

      await printWindowService.open(sessionId);
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw ErrorCatalog.createError(
        'PRINT_WINDOW_CREATION_FAILED',
        undefined,
        error instanceof Error ? error : undefined,
      );
    }
  };
}
