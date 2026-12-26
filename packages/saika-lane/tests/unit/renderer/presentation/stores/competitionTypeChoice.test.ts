// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { startCompetitionType } from '@/renderer/presentation/stores/competitionTypeChoice';
import { useDirectorMembershipStore } from '@/renderer/presentation/stores/directorMembershipStore';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { competitionService } from '@/renderer/services/competitionService';
import { settingsService } from '@/renderer/services/settingsService';

vi.mock('@/renderer/services/competitionService', () => ({
  competitionService: { startCompetition: vi.fn(), startStage: vi.fn() },
}));
vi.mock('@/renderer/services/settingsService', () => ({ settingsService: { saveUserPreferences: vi.fn() } }));

describe('startCompetitionType', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDirectorMembershipStore.setState({ membership: { competitionId: null, revision: 0 }, hydrated: true });
    usePreferencesStore.getState().applyUserPreferences({ competitionTypeId: 'AR60' });
    vi.mocked(competitionService.startCompetition).mockResolvedValue({ competitionId: 'comp-1', sessionId: 's' });
    vi.mocked(competitionService.startStage).mockResolvedValue({ sessionId: 's' });
    vi.mocked(settingsService.saveUserPreferences).mockResolvedValue(undefined);
  });

  it('starts the competition and its first stage, then saves and shows the type', async () => {
    await startCompetitionType('BP60', { startStage: true, requireSaved: false });

    expect(competitionService.startCompetition).toHaveBeenCalledWith({ competitionTypeId: 'BP60' });
    expect(competitionService.startStage).toHaveBeenCalledWith({ competitionId: 'comp-1' });
    expect(settingsService.saveUserPreferences).toHaveBeenCalledWith({ preferences: { competitionTypeId: 'BP60' } });
    expect(usePreferencesStore.getState().competitionTypeId).toBe('BP60');
  });

  it('neither starts the stage nor saves the type when local progress was locked meanwhile', async () => {
    vi.mocked(competitionService.startCompetition).mockImplementation(async () => {
      useDirectorMembershipStore.getState().applyChange({ competitionId: 'remote', revision: 1 });
      return { competitionId: 'comp-1', sessionId: 's' };
    });

    await startCompetitionType('BP60', { startStage: true, requireSaved: false });

    expect(competitionService.startStage).not.toHaveBeenCalled();
    expect(settingsService.saveUserPreferences).not.toHaveBeenCalled();
    expect(usePreferencesStore.getState().competitionTypeId).toBe('AR60');
  });

  it('keeps the started competition and the previous type when an optional save fails', async () => {
    vi.mocked(settingsService.saveUserPreferences).mockRejectedValue(new Error('Save failed'));

    await expect(startCompetitionType('BP60', { startStage: true, requireSaved: false })).resolves.toBeUndefined();
    expect(usePreferencesStore.getState().competitionTypeId).toBe('AR60');
  });

  it('rejects a failed required save without starting a stage', async () => {
    vi.mocked(settingsService.saveUserPreferences).mockRejectedValue(new Error('Save failed'));

    await expect(startCompetitionType('BP60', { startStage: false, requireSaved: true })).rejects.toThrow(
      'Save failed',
    );
    expect(competitionService.startStage).not.toHaveBeenCalled();
    expect(usePreferencesStore.getState().competitionTypeId).toBe('AR60');
  });
});
