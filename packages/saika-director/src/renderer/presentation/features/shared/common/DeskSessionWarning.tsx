// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';

const warningLeadMs = 5 * 60 * 1000;

export function DeskSessionWarning({ expiresAt }: { expiresAt: string }) {
  const [warnedFor, setWarnedFor] = useState<string>();
  useEffect(() => {
    const delay = Date.parse(expiresAt) - warningLeadMs - Date.now();
    const timer = window.setTimeout(() => setWarnedFor(expiresAt), Math.max(0, delay));
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  return (
    <div role="status" className="text-vscode-warning">
      {warnedFor === expiresAt && (
        <p>
          This desk connection expires at <time dateTime={expiresAt}>{new Date(expiresAt).toLocaleTimeString()}</time>.
          Review any unsent work before reconnecting.
        </p>
      )}
    </div>
  );
}
