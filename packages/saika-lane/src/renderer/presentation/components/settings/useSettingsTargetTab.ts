// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { useLoadedValue } from '@/renderer/presentation/hooks/useLoadedValue';
import { startCompetitionType } from '@/renderer/presentation/stores/competitionTypeChoice';
import { isProgressAllowed } from '@/renderer/presentation/stores/localProgressPermission';
import { competitionService } from '@/renderer/services/competitionService';
import { errorMessage } from '@/shared/errors/errorMessage';

/**
 * The competition types of the Target tab and starting one of them. A failed list leaves the tab without types;
 * a failed start is reported with the type's name.
 */
export function useSettingsTargetTab() {
  const competitionTypes = useLoadedValue(() => competitionService.getCompetitionTypes(), []).value ?? [];
  const [isApplying, setIsApplying] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const selectCompetitionType = async (competitionTypeId: string) => {
    if (isApplying || !isProgressAllowed()) return;
    setFailure(null);
    setIsApplying(true);
    try {
      // Saving the preference is non-critical here: the competition has started anyway.
      await startCompetitionType(competitionTypeId, { startStage: true, requireSaved: false });
    } catch (error) {
      const name = competitionTypes.find((type) => type.id === competitionTypeId)?.name ?? competitionTypeId;
      setFailure(`${name} — ${errorMessage(error)}`);
    } finally {
      setIsApplying(false);
    }
  };

  return { competitionTypes, isApplying, failure, selectCompetitionType };
}
