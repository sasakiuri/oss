import { describe, expect, it } from 'vitest';

import { allowanceSubjectKind, is25mFinalProfile, requiresSingleRecoveryLane } from '@/shared/finalRecoveryProfiles';
import { FINAL_RECOVERY_PROCEDURE_PROFILES } from '@/shared/ipc/contracts/finalRecoveries.contract';

describe('Final recovery profile rules', () => {
  it('names the 25m Final profiles', () => {
    expect(FINAL_RECOVERY_PROCEDURE_PROFILES.filter(is25mFinalProfile)).toEqual([
      'PISTOL_25M_RAPID_FIRE',
      'PISTOL_25M_WOMEN',
    ]);
  });

  it('records a 25m Final malfunction for exactly one Lane, and nothing else', () => {
    expect(requiresSingleRecoveryLane('PISTOL_25M_RAPID_FIRE', 'MALFUNCTION')).toBe(true);
    expect(requiresSingleRecoveryLane('PISTOL_25M_WOMEN', 'MALFUNCTION')).toBe(true);
    expect(requiresSingleRecoveryLane('PISTOL_25M_WOMEN', 'EST_FAILURE')).toBe(false);
    expect(requiresSingleRecoveryLane('RIFLE_PISTOL_10M_50M', 'MALFUNCTION')).toBe(false);
  });

  it('counts the malfunction allowance per team only in a Mixed Team Final', () => {
    expect(FINAL_RECOVERY_PROCEDURE_PROFILES.filter((profile) => allowanceSubjectKind(profile) === 'TEAM')).toEqual([
      'RIFLE_PISTOL_10M_50M_MIXED_TEAM',
    ]);
  });
});
