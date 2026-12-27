// SPDX-License-Identifier: Apache-2.0
// @ts-check

// Keep the security floor for deployed services independent of the monorepo's development toolchain.
const minimum = [24, 24, 0];

/** @param {string} version */
export function requireOfficeRuntime(version) {
  const parts = version.split('.').map(Number);
  const [major, minor, patch] = parts;
  if (
    parts.length !== 3 ||
    !parts.every((part) => Number.isSafeInteger(part) && part >= 0) ||
    parts.join('.') !== version ||
    major !== minimum[0] ||
    minor < minimum[1] ||
    (minor === minimum[1] && patch < minimum[2])
  ) {
    throw new Error(`Use a stable Node.js 24 release from ${minimum.join('.')} onward for Saika office deployments.`);
  }
}

/** A string in the port position can select a local socket instead of a TCP listener. */
export function requireListenerAddress(host, port) {
  if (typeof host !== 'string' || !host.trim() || !Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Specify a listening host and port.');
}

/**
 * Local development can use the workspace runtime. Never trust a hostname to resolve to loopback.
 * @param {string} version
 * @param {string} host
 */
export function requireListenerRuntime(version, host) {
  if (host !== '127.0.0.1' && host !== '::1') requireOfficeRuntime(version);
}
