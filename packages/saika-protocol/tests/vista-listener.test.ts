// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { VistaListener, type VistaServer } from '../src/vista-node';

function server(port: number): VistaServer {
  return { port, endpoints: [`http://127.0.0.1:${port}`], close: vi.fn(async () => undefined) };
}

function gate() {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}

describe('VistaListener', () => {
  it('prevents overlapping replacements during persistence and closes before rotating the active port', async () => {
    const first = server(45831);
    const second = server(45831);
    const bind = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const listener = new VistaListener(bind);
    const saving = gate();
    const save = vi.fn(() => saving.waiting);
    const rotate = vi.fn((port: number | null) => {
      expect(first.close).toHaveBeenCalledOnce();
      return port;
    });
    const opening = listener.replace(0, { save });

    await vi.waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith(45831));
    await expect(listener.replace(rotate)).rejects.toThrow('already in progress');
    expect(rotate).not.toHaveBeenCalled();
    saving.release();
    await opening;
    await listener.replace(rotate);
    expect(bind.mock.calls).toEqual([[0], [45831]]);
    expect(listener.endpoints).toEqual(second.endpoints);

    await listener.replace(null);
    expect(second.close).toHaveBeenCalledOnce();
    expect(listener.running).toBe(false);
    expect(listener.endpoints).toEqual([]);
  });

  it.each([true, false])(
    'closes a failed replacement before trying to restore the preceding port (restored=%s)',
    async (restored) => {
      const original = server(45832);
      const failed = server(45833);
      const bind = vi
        .fn()
        .mockResolvedValueOnce(original)
        .mockResolvedValueOnce(failed)
        .mockImplementationOnce(async (port: number) => {
          expect(failed.close).toHaveBeenCalledOnce();
          if (!restored) throw new Error('Port unavailable');
          return server(port);
        });
      const listener = new VistaListener(bind);
      await listener.replace(45832);
      const save = () => {
        throw new Error('Storage full');
      };
      await expect(listener.replace(45833, { save, restoreOnFailure: true })).rejects.toThrow('Storage full');
      expect(bind.mock.calls).toEqual([[45832], [45833], [45832]]);
      expect(listener.endpoints).toEqual(restored ? original.endpoints : []);

      const retry = server(45834);
      bind.mockResolvedValueOnce(retry);
      await listener.replace(45834);
      expect(listener.endpoints).toEqual(retry.endpoints);
      await listener.dispose();
      expect(retry.close).toHaveBeenCalledOnce();
    },
  );

  it('disposes late arrivals once and skips later changes, including their settings writes', async () => {
    const opening = gate();
    const late = server(45831);
    const bind = vi.fn(async () => {
      await opening.waiting;
      return late;
    });
    const listener = new VistaListener(bind);
    const save = vi.fn();
    const first = listener.replace(45831, { save });
    await vi.waitFor(() => expect(bind).toHaveBeenCalledOnce());
    const disposal = listener.dispose();
    expect(listener.dispose()).toBe(disposal);
    opening.release();
    await disposal;
    expect(late.close).toHaveBeenCalledOnce();
    await Promise.all([first, listener.replace(45833, { save })]);
    expect(save).not.toHaveBeenCalled();
    expect(bind).toHaveBeenCalledOnce();
    expect(listener.running).toBe(false);
  });
});
