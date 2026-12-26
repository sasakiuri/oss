// SPDX-License-Identifier: Apache-2.0

/**
 * An Error that carries a wire-visible `code` outside the error catalog. MQTT
 * acknowledgements report the code and the message as given.
 */
export function codedError(code: string, message: string, options?: ErrorOptions): Error & { code: string } {
  const error = new Error(message, options) as Error & { code: string };
  error.code = code;
  return error;
}
