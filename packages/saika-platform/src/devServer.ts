// SPDX-License-Identifier: Apache-2.0
// Check the original spelling before URL parsing can normalize credentials, paths or alternate IP forms.
const localOrigin = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::([1-9]\d{0,4}))?\/?$/i;

/** Returns the local Vite root with one trailing slash, or null to keep the bundled renderer. */
export function resolveDevServerUrl(isPackaged: boolean, input: string | undefined): string | null {
  if (isPackaged !== false || !input) return null;
  const match = localOrigin.exec(input);
  if (!match || (match[1] && Number(match[1]) > 65535)) return null;
  return new URL(input).href;
}
