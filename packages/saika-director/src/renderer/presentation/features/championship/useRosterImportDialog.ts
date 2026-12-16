// SPDX-License-Identifier: MIT
import { useState } from 'react';

import { championshipService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { RosterHistory, RosterImportInput, RosterPreview } from '@/shared/ipc/contracts';

/** The encoding of a roster file. */
export type RosterEncoding = 'auto' | 'shift_jis';

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the roster file.'));
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.readAsDataURL(file);
  });
}

/**
 * The roster import of one event: the reviewed preview, the import history and the commands. One request runs while
 * `pending`; a failure shows its message. An applied import reloads the entries through `onReload`.
 */
export function useRosterImportDialog(eventId: string, onReload: () => Promise<void>) {
  const [pending, setPending] = useState(false);
  const [review, setReview] = useState<{ input: RosterImportInput; preview: RosterPreview } | null>(null);
  const [history, setHistory] = useState<RosterHistory | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  function clearReview() {
    setReview(null);
    setMessage('');
    setError('');
  }
  async function run(work: () => Promise<void>) {
    setPending(true);
    setError('');
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }
  async function preview(file: File | null, encoding: RosterEncoding) {
    if (!file) return;
    clearReview();
    const input = { eventId, source: { base64: await readFileBase64(file), encoding } };
    setReview({ input, preview: unwrap(await championshipService.previewRosterImport(input)) });
  }
  async function apply() {
    if (!review) return;
    const { input, preview } = review;
    setReview(null);
    unwrap(await championshipService.applyRosterImport({ ...input, digest: preview.digest }));
    setMessage('Roster changes saved.');
    setHistory(null);
    await onReload();
  }

  return {
    pending,
    review,
    history,
    message,
    error,
    /** Forgets the preview, the message and the error, as when the file or its encoding changes. */
    clearReview,
    preview: (file: File | null, encoding: RosterEncoding) => run(() => preview(file, encoding)),
    apply: () => run(apply),
    showHistory: () =>
      run(async () => {
        setHistory(unwrap(await championshipService.getRosterImportHistory({ eventId })));
      }),
  };
}
