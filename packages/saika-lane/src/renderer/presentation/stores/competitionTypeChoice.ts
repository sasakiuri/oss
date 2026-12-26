// SPDX-License-Identifier: Apache-2.0
import { competitionService } from '@/renderer/services/competitionService';
import { settingsService } from '@/renderer/services/settingsService';

import { isProgressAllowed } from './localProgressPermission';
import { usePreferencesStore } from './preferencesStore';

/**
 * Starts a new competition of the chosen type and saves the type as the preferred one, which the stores then show.
 *
 * - `startStage`: also starts the first stage, unless local progress was locked meanwhile; the type is then not saved.
 * - `requireSaved`: a failed save rejects; otherwise the competition stays started and the saved type stays as it was.
 */
export async function startCompetitionType(
  competitionTypeId: string,
  { startStage, requireSaved }: { startStage: boolean; requireSaved: boolean },
): Promise<void> {
  const { competitionId } = await competitionService.startCompetition({ competitionTypeId });
  if (startStage) {
    if (!isProgressAllowed()) return;
    await competitionService.startStage({ competitionId });
  }
  try {
    await settingsService.saveUserPreferences({ preferences: { competitionTypeId } });
  } catch (error) {
    if (requireSaved) throw error;
    return;
  }
  usePreferencesStore.getState().applyUserPreferences({ competitionTypeId });
}
