// SPDX-License-Identifier: Apache-2.0
import type { AppUpdateStateDto } from './state';

export interface UpdateInfoLike {
  version: string;
  releaseName?: string | null;
  releaseDate?: string | Date | null;
  releaseNotes?: unknown;
}

function toIsoString(value: string | Date | null | undefined): string | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }

  if (typeof value === 'string' && value.trim() !== '') {
    return value;
  }

  return null;
}

function normalizeReleaseNotes(value: unknown): string | null {
  if (typeof value === 'string') {
    const normalized = value.trim();
    return normalized ? normalized : null;
  }

  if (!Array.isArray(value)) {
    return null;
  }

  const notes = value
    .map((entry) => {
      if (typeof entry === 'string') {
        return entry.trim();
      }

      if (typeof entry !== 'object' || entry === null) {
        return '';
      }

      const note = 'note' in entry && typeof entry.note === 'string' ? entry.note.trim() : '';
      const version = 'version' in entry && typeof entry.version === 'string' ? entry.version.trim() : '';

      if (!note) {
        return '';
      }

      return version ? `${version}\n${note}` : note;
    })
    .filter((entry) => entry.length > 0);

  return notes.length > 0 ? notes.join('\n\n') : null;
}

/** A download may omit metadata that was already supplied when the update was announced. */
export function releaseMetadata(info: UpdateInfoLike, previous?: AppUpdateStateDto) {
  return {
    targetVersion: info.version,
    releaseName: info.releaseName ?? previous?.releaseName ?? null,
    releaseDate: toIsoString(info.releaseDate) ?? previous?.releaseDate ?? null,
    releaseNotes: normalizeReleaseNotes(info.releaseNotes) ?? previous?.releaseNotes ?? null,
  };
}
