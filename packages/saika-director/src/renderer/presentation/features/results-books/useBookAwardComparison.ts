// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { resultsBooksService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import type { BookAwardReview } from '@/shared/ipc/contracts/bookAwardReview.schema';
import type { ResultsBookDto } from '@/shared/ipc/contracts';

/**
 * Compares one award presentation of a results book with a later edition when the operator asks for it. The last
 * comparison stays until it is cleared or replaced; a request clears the error when it starts.
 */
export function useBookAwardComparison(book: ResultsBookDto, presentationId: string) {
  const [comparison, setComparison] = useState<BookAwardReview | null>(null);
  const { run, busy, error } = useAsyncAction();

  const compare = (revisedBookId: string) =>
    run(async () => {
      setComparison(
        unwrap(
          await resultsBooksService.reviewAward({
            championshipId: book.championshipId,
            bookId: book.id,
            presentationId,
            revisedBookId,
          }),
        ),
      );
    });

  return { comparison, clearComparison: () => setComparison(null), busy, error, compare };
}
