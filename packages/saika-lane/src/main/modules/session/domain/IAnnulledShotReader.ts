// SPDX-License-Identifier: Apache-2.0

/**
 * Shots an official decision annulled, such as the originals of a repeated qualification series. They stay stored
 * as evidence but are no longer part of their session. The read runs synchronously, also inside a save.
 */
export interface IAnnulledShotReader {
  annulledShotIds(sessionId: string): readonly string[];
}
