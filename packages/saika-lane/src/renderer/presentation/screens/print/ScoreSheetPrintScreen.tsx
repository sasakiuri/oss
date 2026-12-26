// SPDX-License-Identifier: Apache-2.0
import { useCallback } from 'react';

import { ScoreSheet } from './components/ScoreSheet';
import { useScoreSheetPrintScreen } from './useScoreSheetPrintScreen';

/**
 * Score sheet print screen
 *
 * Retrieves the sessionId from URL query parameters
 * and displays/prints the ScoreSheet data.
 */
export function ScoreSheetPrintScreen() {
  const { scoreSheet, loading, error, pageSize, orientation } = useScoreSheetPrintScreen();

  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  const handleClose = useCallback(() => {
    window.close();
  }, []);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white">
        <div className="text-lg text-gray-500">Loading...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-white">
        <div className="mb-4 text-lg text-red-500">{error}</div>
        <button
          onClick={handleClose}
          className="rounded bg-gray-600 px-4 py-2 text-white transition-colors hover:bg-gray-700"
        >
          Close
        </button>
      </div>
    );
  }

  return (
    <div className="print-container">
      <style>{`@page { size: ${pageSize} ${orientation}; }`}</style>
      <div className="print-preview-controls no-print">
        <button
          onClick={handlePrint}
          className="rounded bg-blue-600 px-4 py-2 text-white transition-colors hover:bg-blue-700"
        >
          Print
        </button>
        <button
          onClick={handleClose}
          className="rounded bg-gray-600 px-4 py-2 text-white transition-colors hover:bg-gray-700"
        >
          Close
        </button>
      </div>
      {scoreSheet && <ScoreSheet data={scoreSheet} />}
    </div>
  );
}
