// SPDX-License-Identifier: Apache-2.0
import { parseMqttEndpoint } from '@sasakiuri/saika-protocol/mqtt-endpoint';

/** Never echo unrecognized settings (including credentials or query parameters) to logs, events or status. */
export function sanitizeBrokerUrl(brokerUrl: string): string {
  return parseMqttEndpoint(brokerUrl) ? brokerUrl : '';
}
