// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { WindowManager } from '@/main/infrastructure/window/WindowManager';
import { receiptDeskModule } from '@/main/modules/receipt-desk';
import { directorOperatorAccess, OperatorAccessService } from '@/main/modules/operator-access';
import { SqliteOperatorAccessStore } from '@/main/modules/operator-access/infra/SqliteOperatorAccessStore';
import { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import { ballotDeskContract } from '@/shared/ipc/contracts/ballotDesk.contract';
import { receiptDeskContract } from '@/shared/ipc/contracts/receiptDesk.contract';
import type { OperatorPermission } from '@/shared/ipc/contracts';

import { migratedDatabase } from '../../../../helpers/database';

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

const password = 'correct horse battery';
const senderId = 2;

async function setup(windowId: string | null = 'main') {
  const database = migratedDatabase();
  const access = new OperatorAccessService(
    new SqliteOperatorAccessStore(database),
    directorOperatorAccess,
    Date.now,
    1024,
  );
  const account = async (name: string, permissions: OperatorPermission[]) =>
    access.saveAccount(1, { id: null, name, permissions, officialRoles: [], disabled: false, password });
  await account('Administrator', ['ADMIN']);
  const windowManager = { findWindowIdByWebContents: () => windowId } as unknown as WindowManager;
  receiptDeskModule.register({
    ipcRouter: new IpcRouter(access),
    operatorAccessService: access,
    windowManager,
    database,
    teamRosterRequests: {} as never,
  });
  const frame = {};
  const event = { sender: { id: senderId, mainFrame: frame }, senderFrame: frame };
  return {
    event,
    account,
    signIn: (name: string) => access.signIn(senderId, name, password),
    signOut: () => access.signOut(senderId),
    setEnabled: (enabled: boolean) => access.setEnabled(1, enabled),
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
      const { connect, account, signIn } = await setup(windowId);
      await account('Desk official', ['OFFICIATE']);
      await signIn('Desk official');
      await expect(connect(channel)).resolves.toMatchObject({
        success: false,
        error: { message: 'Use the Director main window for receipt desk access.' },
      });
    }
    const { connect, event, account, signIn } = await setup();
    await account('Desk official', ['OFFICIATE']);
    await signIn('Desk official');
    await expect(connect(channel, { ...event, senderFrame: {} })).resolves.toMatchObject({
      success: false,
      error: { message: 'Use the Director main window for receipt desk access.' },
    });
    expect(open).not.toHaveBeenCalled();
  });

  it.each(channels)(
    'requires a signed-in officiating operator for the %s, even for reads',
    async (_name, channel, open) => {
      const { connect, account, signIn, signOut, setEnabled } = await setup();
      await account('Equipment official', ['EQUIPMENT']);
      await account('Range official', ['OPERATE']);
      await account('Desk official', ['OFFICIATE']);
      const refused = { success: false, error: { message: expect.stringContaining('Sign in') } };
      for (const enabled of [false, true]) {
        setEnabled(enabled);
        signOut();
        await expect(connect(channel)).resolves.toMatchObject(refused);
        for (const name of ['Equipment official', 'Range official']) {
          await signIn(name);
          await expect(connect(channel)).resolves.toMatchObject(refused);
        }
      }
      expect(open).not.toHaveBeenCalled();

      for (const name of ['Desk official', 'Administrator']) {
        await signIn(name);
        open.mockResolvedValueOnce({ status: async () => ({}) });
        await connect(channel);
        expect(open).toHaveBeenLastCalledWith(expect.stringContaining('/user-data'), expect.any(String), undefined);
      }
    },
  );

  it.each(channels)('rejects the %s result when the signed-in account changes', async (_name, channel, open) => {
    const { connect, account, signIn } = await setup();
    await account('Desk official', ['OFFICIATE']);
    await account('Other official', ['OFFICIATE']);
    await signIn('Desk official');
    open.mockImplementationOnce(async () => {
      await signIn('Other official');
      return { status: async () => ({}) };
    });
    await expect(connect(channel)).resolves.toMatchObject({
      success: false,
      error: { message: 'Records desk account changed. Reconnect.' },
    });
  });
});
