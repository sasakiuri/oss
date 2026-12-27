import { timingSafeEqual } from 'node:crypto';
import { mqttTopicFilters, mqttTopics, parseMqttTopic, type ParsedMqttTopic } from '@sasakiuri/saika-protocol/topics';

export type MqttPrincipalRole = 'DIRECTOR' | 'LANE';

export const EMBEDDED_BROKER_LOOPBACK = '127.0.0.1';

export interface EmbeddedMqttAccount {
  readonly username: string;
  readonly password: string;
  readonly role: MqttPrincipalRole;
}

export type EmbeddedMqttSecurityConfig =
  { readonly mode: 'DISABLED' } | { readonly mode: 'REQUIRED'; readonly accounts: readonly EmbeddedMqttAccount[] };

export interface MqttPrincipal {
  readonly username: string;
  readonly role: MqttPrincipalRole;
}

function validateAccounts(accounts: readonly EmbeddedMqttAccount[]): void {
  if (accounts.length === 0) throw new Error('Required MQTT authentication needs at least one account');
  if (accounts.some(({ username, password }) => !username.trim() || !password.trim())) {
    throw new Error('MQTT accounts require nonblank usernames and passwords');
  }
  if (new Set(accounts.map((account) => account.username)).size !== accounts.length) {
    throw new Error('MQTT account usernames must be unique');
  }
  const directorPasswords = new Set(accounts.filter(({ role }) => role === 'DIRECTOR').map(({ password }) => password));
  if (accounts.some(({ role, password }) => role === 'LANE' && directorPasswords.has(password))) {
    throw new Error('Director and Lane MQTT accounts require distinct passwords');
  }
}

/** Pure authentication and topic-authorization policy for the embedded broker. */
export class EmbeddedMqttAccessPolicy {
  constructor(private readonly config: EmbeddedMqttSecurityConfig) {
    if (config.mode === 'REQUIRED') validateAccounts(config.accounts);
  }

  get enabled(): boolean {
    return this.config.mode === 'REQUIRED';
  }

  authenticate(username: string | undefined, password: Buffer | undefined): MqttPrincipal | null {
    if (this.config.mode === 'DISABLED') return { username: 'anonymous', role: 'DIRECTOR' };
    if (!username || !password) return null;
    const account = this.config.accounts.find((candidate) => candidate.username === username);
    if (!account || !safeEqual(password, Buffer.from(account.password, 'utf8'))) return null;
    return { username: account.username, role: account.role };
  }

  /** Check the role before the broker can replace a live client or resume earlier subscriptions. */
  canConnect(principal: MqttPrincipal, clientId: string, clean: boolean): boolean {
    if (!this.enabled) return true;
    if (!clean) return false;
    const lane = laneIdFromClientId(clientId);
    return principal.role === 'LANE' ? lane !== null : lane === null;
  }

  canPublish(principal: MqttPrincipal, clientId: string, topic: string): boolean {
    if (!topic.startsWith('saika/')) return false;
    if (principal.role === 'DIRECTOR') return true;
    const laneId = laneIdFromClientId(clientId);
    if (!laneId) return false;
    const parsed = parseMqttTopic(topic);
    return parsed !== null && LANE_PUBLISHES[parsed.kind] && 'laneId' in parsed && parsed.laneId === laneId;
  }

  canSubscribe(principal: MqttPrincipal, clientId: string, topic: string): boolean {
    if (principal.role === 'DIRECTOR') return topic.startsWith('saika/');
    const laneId = laneIdFromClientId(clientId);
    if (!laneId) return false;
    if (topic === mqttTopicFilters.laneCommands(laneId)) return true;

    const parts = topic.split('/');
    const competitionId = parts[2];
    if (parts[0] !== 'saika' || parts[1] !== 'competition' || !competitionId) return false;
    return laneCompetitionSubscriptions(competitionId, laneId).includes(topic);
  }
}

export function embeddedMqttSecurityFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): EmbeddedMqttSecurityConfig {
  const configuredMode = environment.SAIKA_MQTT_BROKER_AUTH_MODE?.trim().toUpperCase();
  if (configuredMode === undefined || configuredMode === 'DISABLED') return { mode: 'DISABLED' };
  if (configuredMode !== 'REQUIRED') {
    throw new Error('SAIKA_MQTT_BROKER_AUTH_MODE must be DISABLED or REQUIRED');
  }
  const accounts = [
    account(environment, 'DIRECTOR', 'SAIKA_MQTT_DIRECTOR_USERNAME', 'SAIKA_MQTT_DIRECTOR_PASSWORD'),
    account(environment, 'LANE', 'SAIKA_MQTT_LANE_USERNAME', 'SAIKA_MQTT_LANE_PASSWORD'),
  ];
  validateAccounts(accounts);
  return { mode: 'REQUIRED', accounts };
}

function account(
  environment: Readonly<Record<string, string | undefined>>,
  role: MqttPrincipalRole,
  usernameKey: string,
  passwordKey: string,
): EmbeddedMqttAccount {
  const username = environment[usernameKey]?.trim();
  const password = environment[passwordKey];
  if (!username || !password?.trim())
    throw new Error(`Required MQTT authentication is missing ${usernameKey}/${passwordKey}`);
  return { username, password, role };
}

/** Whether a Lane publishes each topic kind; a Lane may publish only under its own Lane ID. */
const LANE_PUBLISHES: Readonly<Record<ParsedMqttTopic['kind'], boolean>> = {
  laneHardwareState: true,
  laneHardwareShot: true,
  laneHardwareObservation: true,
  laneSafetyState: true,
  laneRangeOfficerRequest: true,
  laneQualificationMalfunctionSignal: true,
  laneEstComplaintSignal: true,
  laneCommand: false,
  laneCommandAcknowledgement: true,
  competitionState: false,
  competitionCue: false,
  laneCompetitionState: true,
  laneAssignment: true,
  laneScore: true,
  competitionShot: true,
  competitionShotObservation: true,
  timedTargetState: true,
  competitionShootOffShot: true,
  qualificationRecoveryState: true,
  qualificationRecoveryShot: true,
  competitionCommand: false,
  competitionCommandAcknowledgement: true,
  laneCompetitionCommand: false,
  laneCompetitionCommandAcknowledgement: true,
  laneQueryRequest: false,
  laneQueryResponse: true,
};

/** Every competition topic a Lane subscribes to; the competition ID may be any single level, including `+`. */
function laneCompetitionSubscriptions(competitionId: string, laneId: string): string[] {
  return [
    mqttTopics.competitionState(competitionId),
    mqttTopics.competitionCue(competitionId),
    mqttTopicFilters.competitionCommands(competitionId),
    mqttTopicFilters.laneCompetitionCommands(competitionId, laneId),
    mqttTopicFilters.laneQueryRequests(competitionId, laneId),
  ];
}

function safeEqual(left: Buffer, right: Buffer): boolean {
  return left.length === right.length && timingSafeEqual(left, right);
}

function laneIdFromClientId(clientId: string): string | null {
  const match = /^saika-lane-([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(
    clientId,
  );
  return match?.[1] ?? null;
}
