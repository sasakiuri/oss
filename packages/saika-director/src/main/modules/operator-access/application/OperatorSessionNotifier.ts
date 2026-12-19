import type { OperatorAccessStatus } from '@/shared/ipc/contracts';

/** What the notifier needs from the operator access service, the windows and the clock. */
export interface OperatorSessionNotifierPorts {
  /** The window's current status; reading it ends an expired session. */
  readonly status: (senderId: number) => OperatorAccessStatus;
  /** Sends the status to the window. False when the window is gone. */
  readonly send: (senderId: number, status: OperatorAccessStatus) => boolean;
  /** Runs `callback` after `delayMs` milliseconds and returns the function that cancels it. */
  readonly schedule: (delayMs: number, callback: () => void) => () => void;
  readonly now: () => number;
}

interface FollowedWindow {
  /** The status the window shows, without the expiry an operation extends. */
  shown: string;
  cancelExpiryCheck: (() => void) | null;
}

/**
 * Tells each window that read its operator access status when that status changes: its operator signs in or out,
 * the session expires or ends with an account change, or the sign-in requirement or the account setup changes. An
 * operation that only extends the session sends nothing.
 */
export class OperatorSessionNotifier {
  private readonly windows = new Map<number, FollowedWindow>();

  constructor(private readonly ports: OperatorSessionNotifierPorts) {}

  /** Records the status a window has just received; later changes are sent to it. */
  follow(senderId: number, status: OperatorAccessStatus): void {
    this.windows.get(senderId)?.cancelExpiryCheck?.();
    this.windows.set(senderId, { shown: shownState(status), cancelExpiryCheck: this.checkAtExpiry(senderId, status) });
  }

  unfollow(senderId: number): void {
    this.windows.get(senderId)?.cancelExpiryCheck?.();
    this.windows.delete(senderId);
  }

  /** Sends each followed window whose status changed its new status, and checks again when its session expires. */
  changed(): void {
    for (const senderId of [...this.windows.keys()]) this.check(senderId);
  }

  private check(senderId: number): void {
    const window = this.windows.get(senderId);
    if (!window) return;
    window.cancelExpiryCheck?.();
    window.cancelExpiryCheck = null;
    const status = this.ports.status(senderId);
    const shown = shownState(status);
    if (shown !== window.shown) {
      if (!this.ports.send(senderId, status)) {
        this.unfollow(senderId);
        return;
      }
      window.shown = shown;
    }
    window.cancelExpiryCheck = this.checkAtExpiry(senderId, status);
  }

  private checkAtExpiry(senderId: number, status: OperatorAccessStatus): (() => void) | null {
    if (status.expiresAt === null) return null;
    return this.ports.schedule(Math.max(0, Date.parse(status.expiresAt) - this.ports.now()), () =>
      this.check(senderId),
    );
  }
}

function shownState({ expiresAt: _expiresAt, ...status }: OperatorAccessStatus): string {
  return JSON.stringify(status);
}
