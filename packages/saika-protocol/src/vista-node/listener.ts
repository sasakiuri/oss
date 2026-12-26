// SPDX-License-Identifier: Apache-2.0
export interface VistaServer {
  port: number;
  endpoints: string[];
  close(): Promise<void>;
}

type ListenerPort = number | null | ((previousPort: number | null) => number | null);

interface ReplaceOptions {
  /** Save only after binding succeeds. A port of zero resolves to the port the OS allocated. */
  save?: (boundPort: number | null) => void | Promise<void>;
  /** Reopen the last running port on failure, e.g. when editing Director settings. */
  restoreOnFailure?: boolean;
}

/**
 * Owns a single advertised listener. The application serializes its commands, including any
 * durable settings writes, and supplies the host factory to keep request permissions local.
 */
export class VistaListener {
  private server: VistaServer | null = null;
  private changing: Promise<void> | null = null;
  private shutdown: Promise<void> | null = null;

  constructor(private readonly bind: (port: number) => Promise<VistaServer>) {}

  get running(): boolean {
    return this.server !== null;
  }

  get endpoints(): string[] {
    return this.server?.endpoints ?? [];
  }

  /**
   * Null disables the listener. A callback runs after the previous listener has closed, so e.g.
   * rotating a secret can preserve the running state established by earlier queued changes.
   */
  async replace(port: ListenerPort, options: ReplaceOptions = {}): Promise<void> {
    if (this.shutdown) return;
    if (this.changing) throw new Error('A Vista listener change is already in progress');
    this.changing = this.change(port, options);
    try {
      await this.changing;
    } finally {
      this.changing = null;
    }
  }

  private async change(port: ListenerPort, options: ReplaceOptions): Promise<void> {
    const previousPort = this.server?.port ?? null;
    await this.close();
    if (this.shutdown) return;
    try {
      const nextPort = typeof port === 'function' ? port(previousPort) : port;
      if (nextPort !== null) await this.open(nextPort);
      if (!this.shutdown) await options.save?.(this.server?.port ?? null);
    } catch (error) {
      await this.close();
      if (options.restoreOnFailure && previousPort !== null && !this.shutdown) {
        try {
          await this.open(previousPort);
        } catch {
          // Leave the listener off and report the original failure to the caller.
        }
      }
      throw error;
    }
  }

  /** Close immediately, prevent later starts and wait for any in-flight bind to release its port. */
  dispose(): Promise<void> {
    this.shutdown ??= Promise.all([this.close(), this.changing?.catch(() => undefined)]).then(() => undefined);
    return this.shutdown;
  }

  private async open(port: number): Promise<void> {
    const server = await this.bind(port);
    if (this.shutdown) await server.close();
    else this.server = server;
  }

  private async close(): Promise<void> {
    const closing = this.server;
    this.server = null;
    await closing?.close();
  }
}
