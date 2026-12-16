import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';

import { ProtestSheet } from './components/ProtestSheet';
import { ProtestFormTransferPanel } from './components/ProtestFormTransferPanel';
import { useProtestPrint } from './useProtestPrint';

export function ProtestPrintScreen({ config }: { config: BoardWindowConfig }) {
  const { snapshot, error, refresh } = useProtestPrint(config.protestId);

  const current = snapshot?.caseId === config.protestId ? snapshot : null;
  return (
    <div className="print-container">
      <div className="print-preview-controls no-print">
        <button className={buttonClass} disabled={!current} onClick={() => window.print()}>
          Print
        </button>
        <button className={buttonClass} onClick={refresh}>
          Refresh
        </button>
        <button className={buttonClass} onClick={() => window.close()}>
          Close
        </button>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : current ? (
        <>
          <ProtestFormTransferPanel
            key={`${current.caseId}:${current.loadedAt}`}
            protest={current.protest}
            parent={current.parent}
          />
          <ProtestSheet protest={current.protest} loadedAt={current.loadedAt} />
          {current.parent && (
            <div className="page-break">
              <ProtestSheet protest={current.parent} loadedAt={current.loadedAt} originalFor={current.protest.id} />
            </div>
          )}
        </>
      ) : (
        <p role="status">Loading protest record…</p>
      )}
    </div>
  );
}

const buttonClass = 'rounded bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 disabled:opacity-50';
