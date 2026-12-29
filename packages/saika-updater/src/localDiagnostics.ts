// SPDX-License-Identifier: Apache-2.0
// The installer and the service must agree on these fixed diagnostics.
// A restoration error also carries a private path after the prefix. Never forward that suffix.
export const UNSUPPORTED_PROVIDER = 'The updater does not support a custom update provider.';
export const STAGED_CHECKSUM_MISMATCH = 'The staged update does not match the downloaded update checksum.';
export const RESTORATION_FAILURE_PREFIX = 'AppImage installation and restoration failed.';
