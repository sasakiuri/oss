// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest';

import { useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';

const initialPreferences = usePreferencesStore.getState();

describe('preferencesStore', () => {
  beforeEach(() => {
    usePreferencesStore.setState(initialPreferences, true);
  });

  it('starts with lane 1, volume 50 and no saved competition type', () => {
    const { laneNumber, audioVolume, competitionTypeId } = usePreferencesStore.getState();
    expect({ laneNumber, audioVolume, competitionTypeId }).toEqual({
      laneNumber: 1,
      audioVolume: 50,
      competitionTypeId: null,
    });
  });

  it('applies only the given preferences', () => {
    usePreferencesStore.getState().applyUserPreferences({ laneNumber: 8, competitionTypeId: 'AR60' });
    usePreferencesStore.getState().applyUserPreferences({ audioVolume: 75 });

    const { laneNumber, audioVolume, competitionTypeId } = usePreferencesStore.getState();
    expect({ laneNumber, audioVolume, competitionTypeId }).toEqual({
      laneNumber: 8,
      audioVolume: 75,
      competitionTypeId: 'AR60',
    });
  });

  it('treats an empty competition type as none saved', () => {
    usePreferencesStore.getState().applyUserPreferences({ competitionTypeId: 'AR60' });
    usePreferencesStore.getState().applyUserPreferences({ competitionTypeId: '' });
    expect(usePreferencesStore.getState().competitionTypeId).toBeNull();
  });

  it.each([
    [-10, 0],
    [150, 100],
    [50.7, 51],
  ])('clamps and rounds the volume %s to %s', (volume, expected) => {
    usePreferencesStore.getState().applyUserPreferences({ audioVolume: volume });
    expect(usePreferencesStore.getState().audioVolume).toBe(expected);
  });

  it('keeps the preferences when the session and the competition reset', () => {
    usePreferencesStore.getState().applyUserPreferences({ laneNumber: 8, audioVolume: 80, competitionTypeId: 'AR60' });
    useSessionStore.setState({ currentSessionId: 'test-session' });

    useSessionStore.getState().resetSession();
    useCompetitionStore.getState().resetCompetition();

    const { laneNumber, audioVolume, competitionTypeId } = usePreferencesStore.getState();
    expect({ laneNumber, audioVolume, competitionTypeId }).toEqual({
      laneNumber: 8,
      audioVolume: 80,
      competitionTypeId: 'AR60',
    });
    expect(useSessionStore.getState().currentSessionId).toBeNull();
  });
});
