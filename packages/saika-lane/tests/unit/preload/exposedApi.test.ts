// SPDX-License-Identifier: Apache-2.0
/**
 * Pins the API the preload script exposes to the renderer: every namespace, every method name with the payload it
 * forwards on its contract channel, and every event subscription, which listens on its contract channel. The exposed
 * object is the renderer's only way into the main process, so any change here must be deliberate.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
}));

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: { invoke: electron.invoke, on: electron.on, removeListener: electron.removeListener },
}));

import { buildPreloadAPI, buildPrintPreloadAPI } from '@/preload/buildPreloadAPI';
import { SHOT_INJECTION_ARGUMENT, eventsContract, shotInjectionContract } from '@/shared/ipc/contracts';
import { laneBridgeContracts } from '@/shared/ipc/laneBridgeContracts';

const operator = '--saika-lane-operator';
const printWindow = '--saika-lane-print';

async function loadPreload(...args: string[]) {
  electron.exposeInMainWorld.mockClear();
  const previous = process.argv;
  try {
    process.argv = [...previous, ...args];
    await import('@/preload/preload');
  } finally {
    process.argv = previous;
  }
}

await loadPreload(operator);
const PROBE = { probe: true };

/** `namespace.method` → the payload it passes after its channel to `ipcRenderer.invoke` when called with PROBE. */
const expectedInvocations: Record<string, unknown[]> = {
  'startup.getStartupState': [],
  'startup.setAsideSavedRun': [],
  'startup.retryStartup': [],
  'session.switchMode': [PROBE],
  'usb.connect': [PROBE],
  'usb.disconnect': [PROBE],
  'usb.listPorts': [],
  'usb.getDevicesByManufacturer': [PROBE],
  'session.getShotHistory': [PROBE],
  'competition.startCompetition': [PROBE],
  'competition.startStage': [PROBE],
  'competition.startNextSeries': [PROBE],
  'competition.endStage': [PROBE],
  'competition.advanceStage': [PROBE],
  'competition.finishCompetition': [PROBE],
  'competition.setAthleteTargetMode': [PROBE],
  'competition.getCompetitionState': [PROBE],
  'competition.getCompetitionTypes': [],
  'settings.saveConnectionSettings': [PROBE],
  'settings.saveUserPreferences': [PROBE],
  'settings.getUserPreferences': [],
  'settings.saveAppSettings': [PROBE],
  'settings.getAppSettings': [],
  'settings.getSettingsFileInfo': [],
  'settings.reviewSoftwareInventory': [PROBE],
  'settings.getReviewedSoftwareInventory': [PROBE],
  'settings.savePrintSettings': [PROBE],
  'report.getScoreSheet': [PROBE],
  'report.openPrintWindow': [PROBE],
  'report.listPrinters': [],
  'report.printReady': [PROBE],
  'window.toggleFullscreen': [],
  'window.minimize': [],
  'window.maximize': [],
  'window.close': [],
  'window.getWindowState': [],
  'mqtt.connectMqtt': [PROBE],
  'mqtt.disconnectMqtt': [],
  'mqtt.getMqttStatus': [],
  'mqtt.getDirectorMembership': [],
  'mqtt.getSafetyState': [],
  'mqtt.getRangeOfficerRequest': [],
  'mqtt.requestRangeOfficer': [PROBE],
  'mqtt.clearRangeOfficerRequest': [PROBE],
  'mqtt.getQualificationMalfunctionSignal': [],
  'mqtt.declareQualificationMalfunction': [PROBE],
  'mqtt.clearQualificationMalfunctionSignal': [PROBE],
  'mqtt.getEstComplaintSignal': [],
  'mqtt.getEstComplaintContext': [],
  'mqtt.declareEstComplaint': [PROBE],
  'mqtt.clearEstComplaintSignal': [PROBE],
  'mqtt.saveMqttSettings': [PROBE],
  'mqtt.getMqttSettings': [],
  'timedTarget.analyzeMeasurements': [PROBE],
  'timedTarget.getTimingProfiles': [],
  'timedTarget.recordTimingInstallation': [PROBE],
  'timedTarget.saveTimingProfile': [PROBE],
  'timedTarget.applyTimingProfile': [PROBE],
  'timedTarget.getState': [],
  'timedTarget.getTimingSettings': [],
  'timedTarget.setTimingSettings': [PROBE],
  'timedTarget.cancel': [PROBE],
  'vista.getStatus': [],
  'vista.resetPairing': [PROBE],
  'vista.setEnabled': [PROBE],
  'updates.getUpdateState': [],
  'updates.checkForUpdates': [],
  'updates.quitAndInstall': [],
};

/** The exposed event subscriptions. */
const expectedEvents = [
  'shotReceived',
  'shotRecorded',
  'shotHistoryRevised',
  'positionExtraNullified',
  'connectionStatusChanged',
  'sessionStarted',
  'modeSwitched',
  'sessionReset',
  'error',
  'logMessage',
  'competitionStateChanged',
  'competitionStateUnavailable',
  'timerTick',
  'timerExpired',
  'safetyStopChanged',
  'competitionCueChanged',
  'timedTargetSequenceChanged',
  'mqttStatusChanged',
  'directorMembershipChanged',
  'fullscreenChanged',
  'updateStateChanged',
];

const api = electron.exposeInMainWorld.mock.calls[0]?.[1] as Record<string, unknown>;

function namespaceMethods(namespace: string): Record<string, (...args: unknown[]) => unknown> {
  return api[namespace] as Record<string, (...args: unknown[]) => unknown>;
}

describe('exposed preload API', () => {
  it('exposes one electronAPI object with these top-level members', () => {
    expect(electron.exposeInMainWorld).toHaveBeenCalledExactlyOnceWith('electronAPI', api);
    expect(Object.fromEntries(Object.entries(api).map(([key, value]) => [key, typeof value]))).toEqual({
      appVersion: 'string',
      competition: 'object',
      hasNativeWindowFrame: 'boolean',
      mqtt: 'object',
      on: 'object',
      report: 'object',
      session: 'object',
      settings: 'object',
      startup: 'object',
      timedTarget: 'object',
      updates: 'object',
      usb: 'object',
      vista: 'object',
      window: 'object',
    });
  });

  it('exposes only the score sheet and print acknowledgement in the print bridge', () => {
    const print = buildPrintPreloadAPI();
    expect(Object.keys(print)).toEqual(['report']);
    expect(Object.keys(print.report).sort()).toEqual(['getScoreSheet', 'printReady']);
    electron.invoke.mockClear();
    void print.report.getScoreSheet({ sessionId: 'assigned' });
    void print.report.printReady({});
    expect(electron.invoke.mock.calls).toEqual([
      [laneBridgeContracts.report.channels.getScoreSheet, { sessionId: 'assigned' }],
      [laneBridgeContracts.report.channels.printReady, {}],
    ]);
    electron.invoke.mockClear();
  });

  it('exposes exactly these procedure methods', () => {
    const exposed = Object.entries(api)
      .filter(([namespace, value]) => namespace !== 'on' && typeof value === 'object')
      .flatMap(([namespace]) =>
        Object.entries(namespaceMethods(namespace)).map(([name, method]) => {
          expect(method, `${namespace}.${name}`).toBeTypeOf('function');
          return `${namespace}.${name}`;
        }),
      );

    expect(exposed.sort()).toEqual(Object.keys(expectedInvocations).sort());
  });

  it.each(Object.entries(expectedInvocations))('%s invokes its contract channel once', (path, payload) => {
    const [namespace, name] = path.split('.') as [keyof typeof laneBridgeContracts, string];
    const channel = (laneBridgeContracts[namespace].channels as Record<string, string>)[name];
    electron.invoke.mockClear();

    void namespaceMethods(namespace)[name]!(PROBE);

    expect(channel).toEqual(expect.any(String));
    expect(electron.invoke.mock.calls).toEqual([[channel, ...payload]]);
  });

  it('exposes exactly these event subscriptions', () => {
    expect(Object.keys(namespaceMethods('on')).sort()).toEqual([...expectedEvents].sort());
  });

  it.each(expectedEvents)('on.%s listens on its contract channel', (name) => {
    const channel = eventsContract.channels[name as keyof typeof eventsContract.channels];
    electron.on.mockClear();
    electron.removeListener.mockClear();
    const listener = vi.fn();

    // Return a distinct parsed value to verify Lane forwards the original payload after validation.
    const schema = eventsContract.events[name as keyof typeof eventsContract.events].schema;
    const accepted = vi.spyOn(schema, 'safeParse').mockReturnValue({ success: true, data: {} } as never);

    const unsubscribe = namespaceMethods('on')[name]!(listener) as () => void;

    expect(electron.on).toHaveBeenCalledExactlyOnceWith(channel, expect.any(Function));
    const handler = electron.on.mock.calls[0]![1] as (event: unknown, data: unknown) => void;
    handler({}, PROBE);
    accepted.mockRestore();
    expect(listener).toHaveBeenCalledExactlyOnceWith(PROBE);
    unsubscribe();
    expect(electron.removeListener).toHaveBeenCalledExactlyOnceWith(channel, handler);
  });
});

describe('window roles', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('publishes only the assigned print methods in a print window', async () => {
    await loadPreload(printWindow);
    expect(electron.exposeInMainWorld.mock.calls).toStrictEqual([
      ['electronAPI', { report: { getScoreSheet: expect.any(Function), printReady: expect.any(Function) } }],
    ]);
  });

  it.each([
    { args: [] },
    { args: [SHOT_INJECTION_ARGUMENT] },
    { args: ['--saika-lane-print=unknown'] },
    { args: [operator, operator] },
    { args: [printWindow, printWindow] },
    { args: [operator, printWindow] },
    { args: [printWindow, operator] },
  ])('exposes no bridge for missing or ambiguous roles ($args)', async ({ args }) => {
    await expect(loadPreload(...args)).rejects.toThrow('Missing or ambiguous window role');
    expect(electron.exposeInMainWorld).not.toHaveBeenCalled();
  });
});

describe('shot injection', () => {
  it('is exposed only when main added its argument to the window', () => {
    expect(api.shotInjection).toBeUndefined();
    const argv = process.argv;
    try {
      process.argv = [...argv, SHOT_INJECTION_ARGUMENT];
      const unpackaged = buildPreloadAPI();
      electron.invoke.mockClear();
      void unpackaged.shotInjection?.recordShot(PROBE as never);
      expect(electron.invoke.mock.calls).toEqual([[shotInjectionContract.channels.recordShot, PROBE]]);
    } finally {
      process.argv = argv;
    }
    expect(buildPreloadAPI().shotInjection).toBeUndefined();
  });
});
