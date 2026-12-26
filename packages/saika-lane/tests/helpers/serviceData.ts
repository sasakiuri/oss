// SPDX-License-Identifier: Apache-2.0
/** A renderer service returns the data of a successful IPC response. */
export function serviceData<T>(
  procedure: { output: { parse(value: unknown): { success: true; data: T } | { success: false } } },
  data: NoInfer<T>,
): T {
  const response = procedure.output.parse({ success: true, data });
  if (!response.success) throw new Error('Expected a successful IPC response');
  return response.data;
}
