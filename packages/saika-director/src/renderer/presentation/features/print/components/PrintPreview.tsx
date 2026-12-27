// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from 'react';

interface PrintPreviewProps {
  loading: boolean;
  error: string | null;
  emptyMessage?: string;
  children: ReactNode;
}

function CloseButton() {
  return (
    <button
      onClick={() => window.close()}
      className="px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded transition-colors"
    >
      Close
    </button>
  );
}

/** Each sheet decides what counts as printable data. Pending and failed reads never expose Print. */
export function PrintPreview({ loading, error, emptyMessage, children }: PrintPreviewProps) {
  if (loading) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center">
        <div className="text-gray-500 text-lg">Loading...</div>
      </div>
    );
  }

  if (error || emptyMessage) {
    return (
      <div className="min-h-screen bg-white flex flex-col items-center justify-center">
        <div className={error ? 'text-red-500 text-lg mb-4' : 'text-gray-500 text-lg mb-4'}>
          {error || emptyMessage}
        </div>
        <CloseButton />
      </div>
    );
  }

  return (
    <div className="print-container">
      <div className="print-preview-controls no-print">
        <button
          onClick={() => window.print()}
          className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
        >
          Print
        </button>
        <CloseButton />
      </div>
      {children}
    </div>
  );
}
