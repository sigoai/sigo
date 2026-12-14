import type { MountQueue } from "./terminal-output-queue.ts";

/** How long output of a hidden mount may wait so ticks coalesce into one record. */
export const HIDDEN_FLUSH_MS = 500;
/** After a mount or size change, hidden output flows unheld this long (attach snapshot, SIGWINCH redraw). */
export const HIDDEN_SETTLE_MS = 1000;

/**
 * Hidden-mount coalescing policy for the terminal output scheduler (SIGO-524 follow-up C1):
 * a hidden agent's spinner costs one record per window instead of one per tick. Showing the
 * mount flushes at once; a full chunk, `immediate` items, and `flushMount` never wait.
 * Output right after a mount or a size change is not held either: it is the attach snapshot or
 * the program's redraw, which the client's first-screen and redraw waits time (<= 150 ms) before a switch.
 */
export class HiddenMountPolicy {
  /** Mounts whose pane is hidden on the client. */
  readonly #hidden = new Set<number>();
  /** Hidden mounts whose output flows unheld until this time (Date.now). */
  readonly #unheldUntil = new Map<number, number>();

  /** Record the client's pane visibility; returns true when the mount became visible again. */
  setHidden(mountId: number, hidden: boolean): boolean {
    if (hidden) {
      this.#hidden.add(mountId);
      return false;
    }
    this.#unheldUntil.delete(mountId);
    return this.#hidden.delete(mountId);
  }

  isHidden(mountId: number): boolean {
    return this.#hidden.has(mountId);
  }

  /** The stream (re)started or the PTY changed size: the following snapshot or redraw is not held. */
  settle(mountId: number, now: number): void {
    if (this.#hidden.has(mountId)) this.#unheldUntil.set(mountId, now + HIDDEN_SETTLE_MS);
  }

  /** Forget a removed mount. */
  forget(mountId: number): void {
    this.#hidden.delete(mountId);
    this.#unheldUntil.delete(mountId);
  }

  /** Milliseconds a hidden mount's queue still coalesces, or undefined when it may be sent now. */
  holdFor(queue: MountQueue, maxChunkBytes: number, now: number): number | undefined {
    if (!this.#hidden.has(queue.mountId) || queue.immediate || queue.interactivePending)
      return undefined;
    if (queue.bytes >= maxChunkBytes) return undefined;
    const unheldUntil = this.#unheldUntil.get(queue.mountId);
    if (unheldUntil !== undefined) {
      if (now < unheldUntil) return undefined;
      this.#unheldUntil.delete(queue.mountId);
    }
    const left = queue.queuedAt + HIDDEN_FLUSH_MS - now;
    return left > 0 ? left : undefined;
  }

  clear(): void {
    this.#hidden.clear();
    this.#unheldUntil.clear();
  }
}
