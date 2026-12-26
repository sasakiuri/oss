// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { MAX_LABEL_SCORE, TARGET_COLORS } from '@/renderer/presentation/components/target/targetColors';

describe('targetColors', () => {
  it('colours every face with one palette and labels the rings up to 8', () => {
    expect(TARGET_COLORS.outerRings.fill).toBe('#E0E0E0');
    expect(TARGET_COLORS.outerRings.stroke).toBe('#2D2D2D');
    expect(TARGET_COLORS.innerRings.fill).toBe('#02C38D');
    expect(TARGET_COLORS.innerRings.stroke).toBe('#FFFFFF');
    expect(TARGET_COLORS.innerTen.fill).toBe('#FFFFFF');
    expect(TARGET_COLORS.innerTen.stroke).toBe('#FFFFFF');
    expect(MAX_LABEL_SCORE).toBe(8);
  });
});
