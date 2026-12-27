// SPDX-License-Identifier: Apache-2.0
export interface MqttEndpoint {
  readonly protocol: 'mqtt' | 'mqtts';
  readonly hostname: string;
  readonly port: number;
}

/**
 * Both applications accept a TCP or TLS endpoint, never a second source of MQTT options.
 * Check the literal authority before URL normalization can erase delimiters, control
 * characters or dot segments. Only the three parsed fields are passed to MQTT.js.
 */
export function parseMqttEndpoint(value: string): MqttEndpoint | null {
  // Longest permitted address: scheme, dotted host with a final dot, port, trailing slash.
  if (value.length > 8 + 254 + 6 + 1 || !/^mqtts?:\/\/(?:[a-z0-9._-]+|\[[a-f0-9:.]+\])(?::\d{1,5})?\/?$/i.test(value)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const protocol = url.protocol === 'mqtts:' ? 'mqtts' : 'mqtt';
  const port = url.port ? Number(url.port) : protocol === 'mqtts' ? 8883 : 1883;
  if (port === 0) return null;
  const host = url.hostname;
  if (host.startsWith('[')) return { protocol, hostname: host.slice(1, -1), port };
  const name = host.endsWith('.') ? host.slice(0, -1) : host;
  if (name.length > 253 || name.split('.').some((label) => !label || label.length > 63)) return null;
  return { protocol, hostname: host, port };
}
