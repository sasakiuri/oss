// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { WindowManager } from '@/main/infrastructure/window/WindowManager';
import { receiptDeskModule } from '@/main/modules/receipt-desk';
import type { OperatorAccessService } from '@/main/modules/operator-access';
import { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import { ballotDeskContract } from '@/shared/ipc/contracts/ballotDesk.contract';
import { receiptDeskContract } from '@/shared/ipc/contracts/receiptDesk.contract';
import type { OperatorAccessStatus, OperatorPermission } from '@/shared/ipc/contracts';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, payload?: unknown) => Promise<unknown>>(),
  openReceiptDesk: vi.fn(),
  openBallotDesk: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getPath: () => '/user-data' },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, payload?: unknown) => Promise<unknown>) =>
      mocks.handlers.set(channel, handler),
  },
}));
vi.mock('@/main/modules/receipt-desk/ReceiptDeskClient', () => ({
  ReceiptDeskClient: { open: mocks.openReceiptDesk },
}));
vi.mock('@/main/modules/receipt-desk/BallotDeskClient', () => ({
  BallotDeskClient: { open: mocks.openBallotDesk },
}));

const expiresAt = '2026-12-15T12:30:00.000Z';

function actor(id: string, permissions: OperatorPermission[]): OperatorAccessStatus {
  return {
    enabled: true,
    setupRequired: false,
    actor: { id, name: id, permissions, officialRoles: [], disabled: false },
    expiresAt,
  };
}

const signedOut: OperatorAccessStatus = { enabled: true, setupRequired: false, actor: null, expiresAt: null };

function setup(windowId: string | null = 'main') {
  let status = actor('official', ['OFFICIATE']);
  const windowManager = { findWindowIdByWebContents: () => windowId } as unknown as WindowManager;
  const operatorAccessService = { status: () => status } as unknown as OperatorAccessService;
  receiptDeskModule.register({
    ipcRouter: new IpcRouter(),
    operatorAccessService,
    windowManager,
    database: {} as never,
  });
  const frame = {};
  const event = { sender: { id: 2, mainFrame: frame }, senderFrame: frame };
  return {
    event,
    signIn: (value: OperatorAccessStatus) => {
      status = value;
    },
    connect: (channel: string, input = event) => mocks.handlers.get(channel)!(input),
  };
}

const channels = [
  ['receipt desk', receiptDeskContract.channels.connect, mocks.openReceiptDesk],
  ['ballot desk', ballotDeskContract.channels.connect, mocks.openBallotDesk],
] as const;

describe('receipt desk access', () => {
  beforeEach(() => {
    mocks.handlers.clear();
    vi.clearAllMocks();
  });

  it.each(channels)('opens the %s only for the main window frame', async (_name, channel, open) => {
    for (const windowId of ['board-window', null]) {
      const { connect } = setup(windowId);
      await expect(connect(channel)).resolves.toMatchObject({
        success: false,
        error: { message: 'Use the Director main window for receipt desk access.' },
      });
    }
    const { connect, event } = setup();
    await expect(connect(channel, { ...event, senderFrame: {} })).resolves.toMatchObject({
      success: false,
      error: { message: 'Use the Director main window for receipt desk access.' },
    });
    expect(open).not.toHaveBeenCalled();
  });

  it.each(channels)(
    'requires a signed-in officiating operator for the %s, even for reads',
    async (_name, channel, open) => {
      const { connect, signIn } = setup();
      const accessControlOff = { ...signedOut, enabled: false };
      for (const status of [
        signedOut,
        accessControlOff,
        actor('equipment', ['EQUIPMENT']),
        actor('range', ['OPERATE']),
      ]) {
        signIn(status);
        await expect(connect(channel)).resolves.toMatchObject({
          success: false,
          error: { message: 'Sign in with the official account enrolled for this receipt desk.' },
        });
      }
      expect(open).not.toHaveBeenCalled();

      for (const [id, permissions] of [
        ['official', ['OFFICIATE']],
        ['administrator', ['ADMIN']],
      ] as const) {
        signIn(actor(id, [...permissions]));
        open.mockResolvedValueOnce({ status: async () => ({}) });
        await connect(channel);
        expect(open).toHaveBeenLastCalledWith(expect.stringContaining('/user-data'), id, undefined);
      }
    },
  );

  it.each(channels)('rejects the %s result when the signed-in account changes', async (_name, channel, open) => {
    const { connect, signIn } = setup();
    open.mockImplementationOnce(async () => {
      signIn(actor('other official', ['OFFICIATE']));
      return { status: async () => ({}) };
    });
    await expect(connect(channel)).resolves.toMatchObject({
      success: false,
      error: { message: 'Records desk account changed. Reconnect.' },
    });
  });
});
