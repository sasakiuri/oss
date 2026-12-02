// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { resultsBooksService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import type { BookAwardReview } from '@/shared/ipc/contracts/bookAwardReview.schema';
import type { ResultsBookDto } from '@/shared/ipc/contracts';
import { inputClass, stackedLabelClass } from '../shared/common/formClasses';
import { Button } from '../shared/common/Button';

const comparisonStatus: Record<BookAwardReview['state'], string> = {
  ORIGINAL_RESULT_UNIDENTIFIED: 'Check the presentation register for the original result.',
  RESULT_MISSING: 'The revised edition has no matching result.',
  RESULT_AMBIGUOUS: 'Several results match the original participant in the revised edition.',
  RESULT_REPLACED: 'The revised edition cites a different result ID.',
  RESULT_CHANGED: 'The result differs between the two editions.',
  RESULT_SOURCE_CHANGED: 'The result row refers to a different source revision.',
  RESULT_UNCHANGED: 'The result agrees between the two editions.',
};

export function BookAwardComparison({
  book,
  editions,
  presentationId,
}: {
  book: ResultsBookDto;
  editions: ResultsBookDto[];
  presentationId: string;
}) {
  const [revisedBookId, setRevisedBookId] = useState('');
  const later = editions.filter((e) => e.versionNumber > book.versionNumber);
  const [comparison, setComparison] = useState<BookAwardReview | null>(null);
  const { run, busy, error } = useAsyncAction();
  if (!later.length) return null;
  return (
    <div className="md:col-span-2">
      <label className={stackedLabelClass}>
        Compare with edition
        <select
          className={inputClass}
          value={revisedBookId}
          disabled={busy}
          onChange={(e) => {
            setRevisedBookId(e.target.value);
            setComparison(null);
          }}
        >
          <option value="">Select edition</option>
          {later.map((edition) => (
            <option key={edition.id} value={edition.id}>
              v{edition.versionNumber} · {edition.finalizedAt ? 'Certified' : 'Draft'}
            </option>
          ))}
        </select>
      </label>
      <Button
        type="button"
        size="sm"
        disabled={busy || !revisedBookId}
        onClick={() =>
          void run(async () => {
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
          })
        }
      >
        Compare award records
      </Button>
      {error && <p role="alert">{error}</p>}
      {comparison && (
        <div aria-live="polite">
          <p>{comparisonStatus[comparison.state]}</p>
          {comparison.original && (
            <p>
              Original v{comparison.originalEdition.version} · {comparison.original.name} · Rank{' '}
              {comparison.original.rank} · Score {comparison.original.totalScore}
            </p>
          )}
          {comparison.revised.map((row) => (
            <p key={row.resultId}>
              {comparison.revisedEdition.certified ? 'Certified' : 'Draft'} v{comparison.revisedEdition.version} ·{' '}
              {row.name} · Rank {row.rank} · Score {row.totalScore}
            </p>
          ))}
          <ul>
            {comparison.corrections.map((c) => (
              <li key={c.applicationId}>
                Result correction · Case {c.caseId} · Decision {c.decisionId}
                {c.withdrawn && ' · Withdrawn'}
              </li>
            ))}
            {comparison.rosterRequests.map((r) => (
              <li key={r.caseId}>
                Team roster request · {r.teamId} · Roster v{r.rosterRevision} · Case {r.caseId}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
