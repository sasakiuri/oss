// SPDX-License-Identifier: MIT
export function readEvidenceRefs(text: string) {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const [kind, digest, ...extra] = line.trim().split(/\s+/);
      if (extra.length) throw new Error('Enter one evidence kind and digest per line.');
      return { kind, digest };
    });
}
