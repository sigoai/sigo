const MAX_TIMEOUT_MS = 2_147_483_647;

export interface RuntimeWakeSchedulerOptions {
  readonly now?: () => number;
  readonly onWakeDue: () => void;
  readonly onIdleDue: () => void;
}

export interface RuntimeWakeScheduler {
  /** Arm or update the single wake timer for `wakeAt` (epoch ms), or cancel it when `null`. */
  scheduleWake(wakeAt: number | null): void;
  cancelWake(): void;
  /** Arm an idle exit timer if not already armed. */
  scheduleIdle(delayMs: number): void;
  cancelIdle(): void;
  dispose(): void;
}

/**
 * Supervisor-side timer controller managing the single durable wake timer (clamping delays beyond
 * Node/Bun's 32-bit `setTimeout` limit) and the Runtime idle-exit grace timer.
 */
export function createRuntimeWakeScheduler(
  options: RuntimeWakeSchedulerOptions,
): RuntimeWakeScheduler {
  const clock = options.now ?? (() => Date.now());
  let wakeTimer: NodeJS.Timeout | undefined;
  let wakeTarget: number | null = null;
  let idleTimer: NodeJS.Timeout | undefined;
  let disposed = false;

  function cancelWake(): void {
    if (wakeTimer !== undefined) {
      clearTimeout(wakeTimer);
      wakeTimer = undefined;
    }
    wakeTarget = null;
  }

  function armWake(target: number): void {
    if (disposed) return;
    if (wakeTimer !== undefined && wakeTarget === target) return;
    cancelWake();
    wakeTarget = target;
    const remaining = Math.max(0, target - clock());
    const step = Math.min(remaining, MAX_TIMEOUT_MS);
    wakeTimer = setTimeout(() => {
      wakeTimer = undefined;
      if (disposed) return;
      if (wakeTarget !== null && clock() < wakeTarget) {
        const nextTarget = wakeTarget;
        wakeTarget = null;
        armWake(nextTarget);
        return;
      }
      wakeTarget = null;
      options.onWakeDue();
    }, step);
    wakeTimer.unref();
  }

  function scheduleWake(wakeAt: number | null): void {
    if (disposed || wakeAt === null || !Number.isFinite(wakeAt)) {
      cancelWake();
      return;
    }
    armWake(wakeAt);
  }

  function cancelIdle(): void {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  }

  function scheduleIdle(delayMs: number): void {
    if (disposed || idleTimer !== undefined) return;
    const clamped = Math.max(0, Math.min(delayMs, MAX_TIMEOUT_MS));
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (disposed) return;
      options.onIdleDue();
    }, clamped);
    idleTimer.unref();
  }

  function dispose(): void {
    disposed = true;
    cancelWake();
    cancelIdle();
  }

  return {
    scheduleWake,
    cancelWake,
    scheduleIdle,
    cancelIdle,
    dispose,
  };
}
