// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp, resetAppInitialization, type AppServices } from '@/main/composition/createContainer';
import { SqliteEstBackupCapturePlanRepository } from '@/main/modules/est-backup-capture/infra/SqliteEstBackupCapturePlanRepository';
import { ProtestCase } from '@/main/modules/protests/domain/ProtestCase';
import { PublicationHolds } from '@/main/modules/result-publication';
import { VerifiedResultPublicationReadiness } from '@/main/modules/result-publication/infra/VerifiedResultPublicationReadiness';
import { SqliteResultPublicationRepository } from '@/main/modules/result-publication/infra/SqliteResultPublicationRepository';
import { SqliteFinalResultDeclarationRepository } from '@/main/modules/result-publication/infra/SqliteFinalResultDeclarationRepository';
import { MqttTransport } from '@/main/modules/mqtt/infra/MqttTransport';
import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';
import { ModuleLoader } from '@/main/shared-infra/module/ModuleLoader';
import {
  championshipContract,
  eventsContract,
  protestsContract,
  resultPublicationContract,
  type ParticipantListResponse,
} from '@/shared/ipc/contracts';
import { backupCaptureReadinessContract, type BackupCaptureReadinessDto } from '@/shared/ipc/contracts';
import { operatorAccessContract } from '@/shared/ipc/contracts';
import { publicationReviewPolicyContract, type PublicationReviewPolicyStatus } from '@/shared/ipc/contracts';

import { directorProcedures } from '../../../helpers/directorProcedures';

const desktop = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (event: unknown, payload?: unknown) => Promise<unknown>>(),
  brokerRunning: false,
}));

vi.mock('electron', () => ({
  app: { getPath: () => desktop.userData, getVersion: () => '0.4.0', isPackaged: false },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload?: unknown) => Promise<unknown>) => {
      if (desktop.handlers.has(channel)) throw new Error(`Duplicate native IPC channel: ${channel}`);
      desktop.handlers.set(channel, handler);
    },
  },
  BrowserWindow: class {},
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })) },
}));
vi.mock('@/main/modules/mqtt/infra/MqttTransport', async () => {
  const { FakeMqttTransport } = await import('../../../helpers/FakeMqttTransport');
  return { MqttTransport: FakeMqttTransport };
});
vi.mock('@/main/modules/mqtt/infra/EmbeddedMqttBroker', () => ({
  EmbeddedMqttBroker: class {
    readonly port: number;
    constructor({ port }: { port: number }) {
      this.port = port;
    }
    get running() {
      return desktop.brokerRunning;
    }
    async start() {
      desktop.brokerRunning = true;
    }
    async stop() {
      desktop.brokerRunning = false;
    }
  },
}));

describe('Director application composition', () => {
  let application: AppServices | undefined;
  let registry: ServiceRegistry;
  let directory: string;
  const beforeInstall = vi.fn(async () => undefined);
  const onInstallError = vi.fn();

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'saika-director-composition-'));
    desktop.userData = directory;
    desktop.handlers.clear();
    desktop.brokerRunning = false;
    resetAppInitialization();
    for (const method of ['log', 'info', 'debug', 'warn', 'error'] as const)
      vi.spyOn(console, method).mockImplementation(() => undefined);
    const load = vi.spyOn(ModuleLoader.prototype, 'load');
    application = createApp(join(directory, 'dist/preload/index.js'), { beforeInstall, onInstallError });
    registry = load.mock.calls[0]![1];
  });

  afterEach(async () => {
    await application?.lifecycle.stopAll();
    application = undefined;
    vi.restoreAllMocks();
    resetAppInitialization();
    await rm(directory, { recursive: true, force: true });
  });

  function windowSender(id: number) {
    const sender = Object.assign(new EventEmitter(), {
      id,
      isDestroyed: () => false,
      send: vi.fn(),
      mainFrame: { isDestroyed: () => false, detached: false },
    });
    application!.windowManager.registerMainWindow({
      on: vi.fn(),
      isDestroyed: () => false,
      webContents: sender,
    } as unknown as BrowserWindow);
    return sender;
  }

  async function invoke<T>(channel: string, payload?: unknown, senderId = 1): Promise<T> {
    const handler = desktop.handlers.get(channel);
    expect(handler, `Missing IPC registration: ${channel}`).toBeTypeOf('function');
    const sender = windowSender(senderId);
    return handler!({ sender, senderFrame: sender.mainFrame }, payload) as Promise<T>;
  }

  async function createEvent(eventType = 'BP60') {
    const championship = await invoke<{ success: boolean; data: string }>(championshipContract.channels.create, {
      name: 'Composition championship',
      date: '2026-09-13',
      venue: 'Test range',
    });
    expect(championship.success).toBe(true);
    const event = await invoke<{ success: boolean; data: string }>(championshipContract.channels.createEvent, {
      championshipId: championship.data,
      name: 'Qualification',
      eventType,
    });
    expect(event.success).toBe(true);
    return { championshipId: championship.data, eventId: event.data };
  }

  it('registers a main handler for every bridge procedure and for nothing else', () => {
    expect([...desktop.handlers.keys()].sort()).toEqual(
      directorProcedures()
        .map(({ channel }) => channel)
        .sort(),
    );
  });

  it('limits a results print window to the participants in its assigned event and relay', async () => {
    const { eventId } = await createEvent();
    const { channels } = championshipContract;
    const saved = await invoke<{ success: true; data: ParticipantListResponse }>(channels.saveParticipants, {
      eventId,
      participants: [
        { playerName: 'Alice', affiliation: 'First' },
        { playerName: 'Bob', affiliation: 'Second' },
      ],
    });
    expect(saved.success).toBe(true);
    const [other, assigned] = saved.data.participants;
    expect(
      await invoke(channels.saveFiringPointAssignments, {
        eventId,
        assignments: [
          { relayNumber: 1, firingPointNumber: 1, participantId: other!.id },
          { relayNumber: 2, firingPointNumber: 1, participantId: assigned!.id },
        ],
      }),
    ).toMatchObject({ success: true });
    vi.spyOn(application!.windowManager, 'findWindowIdByWebContents').mockReturnValue('secondary');
    vi.spyOn(application!.windowManager, 'getWindowConfig').mockReturnValue({
      type: 'results-list-print',
      eventId,
      relayNumber: 2,
      round: 'Qualification',
    });

    expect(await invoke(channels.getParticipants, { eventId }, 54)).toMatchObject({
      success: true,
      data: { participants: [assigned] },
    });
    expect(await invoke(channels.getParticipants, { eventId: randomUUID() }, 54)).toMatchObject({
      success: false,
      data: null,
      error: { code: 'IPC_FORBIDDEN' },
    });
  });

  it('only returns the stored parent of an appeal to its print window when the scopes match', async () => {
    const scopeId = randomUUID();
    const fields = {
      scopeType: 'EVENT' as const,
      scopeId,
      subject: 'Decision',
      statement: 'Review requested',
      lodgedBy: 'Team Official',
      lodgedAt: new Date(),
      openedBy: 'Jury Member',
    };
    const parent = ProtestCase.create({ ...fields, kind: 'WRITTEN' });
    const unrelated = ProtestCase.create({ ...fields, kind: 'WRITTEN' });
    const appeal = ProtestCase.create({ ...fields, kind: 'APPEAL', parentProtestId: parent.id });
    const mismatched = ProtestCase.create({
      ...fields,
      scopeId: randomUUID(),
      kind: 'APPEAL',
      parentProtestId: parent.id,
    });
    for (const record of [parent, unrelated, appeal, mismatched]) registry.protestRepository.appendCase(record);
    vi.spyOn(application!.windowManager, 'findWindowIdByWebContents').mockReturnValue('secondary');
    const config = vi.spyOn(application!.windowManager, 'getWindowConfig');
    const query = (caseId: string) => invoke(protestsContract.channels.getById, { caseId }, 55);
    const forbidden = { success: false, data: null, error: { code: 'IPC_FORBIDDEN' } };

    config.mockReturnValue({ type: 'protest-print', protestId: appeal.id });
    expect(await query(parent.id)).toMatchObject({ success: true, data: { id: parent.id } });
    expect(await query(unrelated.id)).toMatchObject(forbidden);
    config.mockReturnValue({ type: 'protest-print', protestId: mismatched.id });
    expect(await query(parent.id)).toMatchObject(forbidden);
  });

  it('connects championship commands and result readers to the same migrated database', async () => {
    const { championshipId, eventId } = await createEvent();
    expect(application!.databaseManager.getDatabase()).toBe(registry.database);
    expect(await invoke(championshipContract.channels.getDetail, { id: championshipId })).toMatchObject({
      success: true,
      data: { id: championshipId, events: [{ id: eventId, eventType: 'BP60' }] },
    });
    expect(registry.qualificationResultsReader.getByEvent(eventId)).toEqual([]);
    expect(() => createApp('/another/preload.js', { beforeInstall, onInstallError })).toThrow('Double initialization');
    expect(application!.updater.getState()).toMatchObject({ status: 'unsupported', currentVersion: '0.4.0' });
  });

  it('enforces saved backup capture readiness through the shared competition start checks', async () => {
    const { eventId } = await createEvent();
    const competitionId = randomUUID();
    const initial = await invoke<{ success: true; data: BackupCaptureReadinessDto }>(
      backupCaptureReadinessContract.channels.get,
      { competitionId },
    );
    expect(initial.data.health.state).toBe('DISABLED');
    const settings = {
      competitionId,
      eventId,
      mode: 'REQUIRED',
      maximumAgeMilliseconds: 15_000,
      expectedRevision: initial.data.revision,
    };
    expect(await invoke(backupCaptureReadinessContract.channels.save, settings)).toMatchObject({
      success: true,
      data: { health: { state: 'STOPPED' } },
    });
    const scope = { competitionId, phase: 'MATCH' as const, laneIds: [] };
    expect(registry.competitionStartReadiness.getStartIssues(scope)).toContainEqual(
      expect.objectContaining({ code: 'BACKUP_CAPTURE_HEALTH', blocking: true }),
    );
    expect(() => registry.competitionStartReadiness.assertAllowed(scope)).toThrow('Cannot start MATCH');
    expect(await invoke(backupCaptureReadinessContract.channels.save, settings)).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('reload') },
    });
    const target = registry.operationalSettingTargets.find(({ id }) => id === 'backup-capture')!;
    expect((await target.read(competitionId)).mode).toBe('REQUIRED');
    await target.write(competitionId, 'DISABLED');
    expect(() => registry.competitionStartReadiness.assertAllowed(scope)).not.toThrow();
    const plans = new SqliteEstBackupCapturePlanRepository(registry.database);
    plans.save({
      eventId,
      sourceLabel: 'Independent CSV',
      feed: { adapter: 'file', options: { path: '/unused.csv' } },
      parser: null,
      intervalMilliseconds: 1000,
      snapshotMode: 'COMPLETE_FILES',
      resumeOnStartup: false,
      enabled: false,
    });
    expect(await invoke(backupCaptureReadinessContract.channels.sources)).toEqual({
      success: true,
      data: [{ eventId, label: 'Qualification · Independent CSV' }],
    });
    await expect(registry.estBackupCaptureService.start(randomUUID(), 1000)).rejects.toThrow('existing event');
  });

  it('reads each list and its publication record once in the same transaction and in the required order', async () => {
    const { eventId } = await createEvent();
    const final = await createEvent('BR60S_FINAL');
    const steps: string[] = [];
    const record = (step: string) => {
      expect(registry.database.inTransaction).toBe(true);
      steps.push(step);
    };
    const verify = VerifiedResultPublicationReadiness.prototype.read;
    vi.spyOn(VerifiedResultPublicationReadiness.prototype, 'read').mockImplementation(function (
      this: VerifiedResultPublicationReadiness,
      ...args
    ) {
      record('verify');
      return verify.apply(this, args);
    });
    const guard = PublicationHolds.prototype.guard;
    vi.spyOn(PublicationHolds.prototype, 'guard').mockImplementation(function (this: PublicationHolds, ...args) {
      record('holds');
      return guard.apply(this, args);
    });
    const history = SqliteResultPublicationRepository.prototype.findByEvent;
    vi.spyOn(SqliteResultPublicationRepository.prototype, 'findByEvent').mockImplementation(function (
      this: SqliteResultPublicationRepository,
      ...args
    ) {
      record('journal');
      return history.apply(this, args);
    });
    const declaration = SqliteFinalResultDeclarationRepository.prototype.findByEvent;
    vi.spyOn(SqliteFinalResultDeclarationRepository.prototype, 'findByEvent').mockImplementation(function (
      this: SqliteFinalResultDeclarationRepository,
      ...args
    ) {
      record('declaration');
      return declaration.apply(this, args);
    });
    const check = (expected: string[]) => {
      expect(steps.splice(0)).toEqual(expected);
      expect(registry.database.inTransaction).toBe(false);
    };
    registry.resultPublicationService.getStatus(eventId, 'QUALIFICATION');
    check(['journal', 'verify', 'holds']);
    registry.finalResultDeclarationService.getStatus(final.eventId);
    check(['verify', 'holds', 'declaration']);
    registry.resultBoardSnapshotService.getSnapshot(eventId, 'QUALIFICATION');
    check(['verify', 'holds', 'journal']);
    registry.resultBoardSnapshotService.getSnapshot(final.eventId, 'FINAL');
    check(['verify', 'holds', 'declaration']);
    registry.printableResultLists.read(eventId, 1);
    check(['verify', 'holds', 'journal']);
    vi.mocked(VerifiedResultPublicationReadiness.prototype.read).mockImplementationOnce(() => {
      record('error');
      throw new Error('Verification failed');
    });
    expect(() => registry.resultPublicationService.getStatus(eventId, 'QUALIFICATION')).toThrow('Verification failed');
    check(['journal', 'error']);
  });

  it('keeps the displayed, printed and queried status consistent with each result list', async () => {
    const { eventId } = await createEvent();
    const journal = vi.spyOn(SqliteResultPublicationRepository.prototype, 'findByEvent');
    const declarations = vi.spyOn(SqliteFinalResultDeclarationRepository.prototype, 'findByEvent');
    const status = registry.resultPublicationService.getStatus(eventId, 'QUALIFICATION');
    const board = registry.resultBoardSnapshotService.getSnapshot(eventId, 'QUALIFICATION');
    const print = registry.printableResultLists.read(eventId);
    expect(journal.mock.calls).toEqual(Array(3).fill([eventId, 'QUALIFICATION']));
    expect(declarations).not.toHaveBeenCalled();
    journal.mockClear();
    expect(status.status).toBe('DRAFT');
    expect(board.state).toBe(status.status);
    expect(board.snapshotRevision).toBe(status.currentSnapshotRevision);
    expect(print.certification.status).toBe(status.status);
    expect(print.certification.publicationCurrent).toBe(status.publicationCurrent);
    const final = await createEvent('BR60S_FINAL');
    const declaration = registry.finalResultDeclarationService.getStatus(final.eventId);
    const finalBoard = registry.resultBoardSnapshotService.getSnapshot(final.eventId, 'FINAL');
    expect(declarations.mock.calls).toEqual([[final.eventId], [final.eventId]]);
    expect(journal).not.toHaveBeenCalled();
    expect(declaration.declaration).toBeNull();
    expect(finalBoard.state).toBe('DRAFT');
    expect(finalBoard.snapshotRevision).toBe(declaration.currentSnapshotRevision);
  });

  it('refuses unregistered senders and subframes even without operator sign-in', async () => {
    const sender = windowSender(1);
    const create = desktop.handlers.get(championshipContract.channels.create)!;
    for (const event of [
      { sender, senderFrame: { ...sender.mainFrame } },
      { sender: { ...sender }, senderFrame: sender.mainFrame },
      { sender, senderFrame: null },
    ]) {
      await expect(create(event, {})).resolves.toMatchObject({ success: false, error: { code: 'IPC_FORBIDDEN' } });
    }
  });

  it('stops checking the same signed-out status when a window is destroyed', async () => {
    const sender = windowSender(41);
    const readStatus = desktop.handlers.get(operatorAccessContract.channels.status)!;
    const status = vi.spyOn(registry.operatorAccessService, 'status');
    await readStatus({ sender, senderFrame: sender.mainFrame });
    await readStatus({ sender, senderFrame: sender.mainFrame });
    status.mockClear();
    registry.operatorAccessService.signOut(42);
    expect(status).toHaveBeenCalledWith(41);
    status.mockClear();
    expect(sender.listenerCount('destroyed')).toBe(1);
    sender.emit('destroyed');
    registry.operatorAccessService.signOut(42);
    expect(status).not.toHaveBeenCalledWith(41);
    expect(status).toHaveBeenCalledWith(42);
  });

  it('uses current operator identity for publication signatures and denies unauthenticated writes', async () => {
    const { eventId } = await createEvent();
    expect(
      await invoke(operatorAccessContract.channels.saveAccount, {
        id: null,
        name: 'Test Jury',
        password: 'a-long-test-password',
        permissions: ['ADMIN'],
        officialRoles: ['RTS_JURY'],
        disabled: false,
      }),
    ).toMatchObject({ success: true, data: { actor: { name: 'Test Jury' } } });
    expect(await invoke(operatorAccessContract.channels.setEnabled, { enabled: true })).toMatchObject({
      success: true,
      data: { enabled: true },
    });
    const status = await invoke<{ success: true; data: PublicationReviewPolicyStatus }>(
      publicationReviewPolicyContract.channels.get,
      { eventId, resultScope: 'QUALIFICATION' },
    );
    const request = {
      eventId,
      resultScope: 'QUALIFICATION',
      mode: 'PINNED',
      settings: status.data.effectiveSettings,
      expectedRevision: status.data.revision,
      officialName: 'Untrusted request name',
      reason: 'Approve the event review policy',
    };
    expect(await invoke(publicationReviewPolicyContract.channels.save, request, 2)).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('Sign in') },
    });
    expect(await invoke(publicationReviewPolicyContract.channels.save, request)).toMatchObject({
      success: true,
      data: { history: [{ signingEvidence: { method: 'AUTHENTICATED', recordedBy: 'Test Jury' } }] },
    });
    expect(
      await invoke(publicationReviewPolicyContract.channels.get, { eventId, resultScope: 'QUALIFICATION' }, 2),
    ).toMatchObject({ success: true, data: { mode: 'PINNED' } });
  });

  it('applies operational publication settings to live policy defaults', async () => {
    const { eventId } = await createEvent();
    const mappings = [
      ['publication-observations', 'requireObservationReviews'],
      ['publication-equipment', 'requireEquipmentChecksComplete'],
      ['publication-protests', 'requireProtestCasesComplete'],
      ['publication-incidents', 'requireIncidentReports'],
      ['publication-recoveries', 'requireFinalRecoveriesComplete'],
    ] as const;
    for (const [id, key] of mappings) {
      const target = registry.operationalSettingTargets.find((entry) => entry.id === id)!;
      await target.write(eventId, 'REQUIRED');
      expect((await target.read(eventId)).mode).toBe('REQUIRED');
      expect(application!.appConfigService.get(`resultPublication.${key}`)).toBe(true);
      const status = await invoke<{ success: true; data: PublicationReviewPolicyStatus }>(
        publicationReviewPolicyContract.channels.get,
        { eventId, resultScope: 'QUALIFICATION' },
      );
      expect(status.data.effectiveSettings[key]).toBe(true);
      await target.write(eventId, 'DISABLED');
      expect((await target.read(eventId)).mode).toBe('DISABLED');
    }
    const authentication = registry.operationalSettingTargets.find(({ id }) => id === 'operator-access')!;
    expect((await authentication.read(eventId)).mode).toBe('DISABLED');
    expect(() => authentication.write(eventId, 'REQUIRED')).toThrow('administrator');
  });

  it('installs the operational settings outside MQTT before its own, in preview order', async () => {
    expect(registry.operationalSettingTargets.map(({ id, scope }) => id + ' ' + scope)).toEqual([
      'backup-capture COMPETITION',
      'publication-observations DIRECTOR',
      'publication-equipment DIRECTOR',
      'publication-protests DIRECTOR',
      'operator-access DIRECTOR',
      'publication-incidents DIRECTOR',
      'publication-recoveries DIRECTOR',
      'relay COMPETITION',
      'inspection COMPETITION',
    ]);
    const competitionId = randomUUID();
    for (const id of ['relay', 'inspection']) {
      const target = registry.operationalSettingTargets.find((entry) => entry.id === id)!;
      const before = await target.read(competitionId);
      await target.write(competitionId, 'REQUIRED');
      const after = await target.read(competitionId);
      expect(after.mode).toBe('REQUIRED');
      expect(JSON.parse(after.context)).toEqual({ ...JSON.parse(before.context), mode: 'REQUIRED' });
    }
  });

  it('saves publication review settings and serves them as live policy defaults', async () => {
    const { eventId } = await createEvent();
    const settings = {
      requireObservationReviews: true,
      requireIncidentReports: false,
      requireFinalRecoveriesComplete: true,
      requireProtestCasesComplete: false,
      requireEquipmentChecksComplete: true,
    };

    expect(await invoke(resultPublicationContract.channels.setReviewSettings, settings)).toEqual({
      success: true,
      data: settings,
    });

    expect(await invoke(resultPublicationContract.channels.getReviewSettings)).toEqual({
      success: true,
      data: settings,
    });
    for (const [key, value] of Object.entries(settings)) {
      expect(application!.appConfigService.get(`resultPublication.${key}` as never)).toBe(value);
    }
    const status = await invoke<{ success: true; data: PublicationReviewPolicyStatus }>(
      publicationReviewPolicyContract.channels.get,
      { eventId, resultScope: 'FINAL' },
    );
    expect(status.data.defaults).toEqual(settings);
  });

  it('starts module transports and stops them before closing the database and event forwarding', async () => {
    const send = vi.fn();
    application!.windowManager.registerMainWindow({
      on: vi.fn(),
      isDestroyed: () => false,
      webContents: { send },
    } as unknown as BrowserWindow);
    const disconnect = vi.spyOn(MqttTransport.prototype, 'disconnect');
    await application!.lifecycle.startAll();
    expect(desktop.brokerRunning).toBe(true);
    registry.eventBus.emit({
      type: 'LaneTimerTick',
      laneId: 'lane-1',
      remainingTime: 42,
      phase: 'ACTIVE',
      timestamp: 1,
    });
    expect(send).toHaveBeenCalledWith(eventsContract.channels.laneTimerTick, {
      laneId: 'lane-1',
      remainingTime: 42,
      phase: 'ACTIVE',
    });
    disconnect.mockClear();
    const stopCapture = vi.spyOn(registry.estBackupCaptureService, 'dispose');
    const closeDatabase = vi.spyOn(application!.databaseManager, 'close');
    await application!.lifecycle.stopAll();
    expect(disconnect).toHaveBeenCalled();
    expect(stopCapture).toHaveBeenCalled();
    expect(disconnect.mock.invocationCallOrder[0]).toBeLessThan(closeDatabase.mock.invocationCallOrder[0]!);
    expect(stopCapture.mock.invocationCallOrder[0]).toBeLessThan(closeDatabase.mock.invocationCallOrder[0]!);
    expect(desktop.brokerRunning).toBe(false);
    expect(registry.database.open).toBe(false);
    send.mockClear();
    registry.eventBus.emit({
      type: 'LaneTimerTick',
      laneId: 'lane-1',
      remainingTime: 41,
      phase: 'ACTIVE',
      timestamp: 2,
    });
    expect(send).not.toHaveBeenCalled();
    application = undefined;
  });
});
