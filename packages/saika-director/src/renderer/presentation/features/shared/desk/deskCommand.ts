// SPDX-License-Identifier: Apache-2.0

/** How long the Node accepts a desk command after the desk built it. */
const commandLifetimeMs = 60_000;

/**
 * The identity of a new desk command for the Node. Sending the same identity again repeats that command instead of
 * adding one; the Node refuses the command once it expires.
 */
export function deskCommandIdentity() {
  return { commandId: crypto.randomUUID(), expiresAt: new Date(Date.now() + commandLifetimeMs).toISOString() };
}
