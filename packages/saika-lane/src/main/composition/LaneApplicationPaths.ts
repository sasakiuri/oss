// SPDX-License-Identifier: Apache-2.0
export interface LaneApplicationPaths {
  userDataPath: string;
  preloadPath: string;
  rendererDirectory: string;
  /** Whether the renderer may record shots without a target (unpackaged builds: development and E2E). */
  shotInjection: boolean;
}
