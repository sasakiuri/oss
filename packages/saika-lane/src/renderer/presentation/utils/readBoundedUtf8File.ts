// SPDX-License-Identifier: Apache-2.0

/** Reads a chosen file as UTF-8 text; rejects with `tooLargeMessage` above `maxBytes`, and on invalid UTF-8. */
export async function readBoundedUtf8File(file: File, maxBytes: number, tooLargeMessage: string): Promise<string> {
  if (file.size > maxBytes) throw new Error(tooLargeMessage);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
}
