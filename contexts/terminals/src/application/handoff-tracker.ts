import { HANDOFF_DWELL_MS, HANDOFF_TTL_MS, type Handoff } from "../handoff.ts";
import type { TerminalInbox } from "../inbox.ts";
import type { TerminalTarget } from "./terminal-control.ts";

/** Resolves the terminal's current display title; returns undefined if the terminal is gone or not live (produces no handoff). */
export type ResolveHandoffTitle = (
  target: TerminalTarget,
  signal: AbortSignal,
) => Promise<string | undefined>;

export interface HandoffTrackerOptions {
  now?: () => number;
  dwellMs?: number;
  ttlMs?: number;
}

/** Source of projections carrying Inbox state (in Host daemon, the Agent projection wrapped with Inbox markers). */
export interface InboxProjectionSource<T extends { inbox: TerminalInbox }> {
  current(): T | undefined;
  subscribe(listener: () => void): () => void;
}

function sameTarget(a: TerminalTarget, b: TerminalTarget) {
  return a.coreId === b.coreId && a.terminalId === b.terminalId;
}

/**
 * Handoff entries derived from desktop focus and away presence (held by the environment, transient).
 * Desktop reports the last focused terminal (with focus start time) and away/return via the host channel;
 * if focus lasted long enough on departure, resolves the terminal title once to create a handoff entry,
 * which clears on expiry, upon returning to the computer, or when another device opens the terminal.
 * All timestamps come from the same computer's clock, so re-reporting after a host restarts Host daemon yields the same result.
 */
export class HandoffTracker {
  readonly #environmentId: string;
  readonly #resolveTitle: ResolveHandoffTitle;
  readonly #now: () => number;
  readonly #dwellMs: number;
  readonly #ttlMs: number;
  readonly #listeners = new Set<() => void>();
  #focus: { target: TerminalTarget; since: number } | undefined;
  #awaySince: number | undefined;
  #handoff: Handoff | undefined;
  /** Pending title lookup for the current departure; aborted on return, open, or close. */
  #pending: { target: TerminalTarget; controller: AbortController } | undefined;
  #expiry: ReturnType<typeof setTimeout> | undefined;

  constructor(
    environmentId: string,
    resolveTitle: ResolveHandoffTitle,
    options: HandoffTrackerOptions = {},
  ) {
    this.#environmentId = environmentId;
    this.#resolveTitle = resolveTitle;
    this.#now = options.now ?? Date.now;
    this.#dwellMs = options.dwellMs ?? HANDOFF_DWELL_MS;
    this.#ttlMs = options.ttlMs ?? HANDOFF_TTL_MS;
  }

  /** Last terminal focused on desktop (`null` if none) and focus start time; does not affect an existing handoff. */
  focus(target: TerminalTarget | null, since: number): void {
    this.#focus = target
      ? { target: { coreId: target.coreId, terminalId: target.terminalId }, since }
      : undefined;
  }

  /** Computer lock/idle (away) or user return. Returning clears any handoff; duplicate away reports do not recompute. */
  presence(away: boolean, at: number): void {
    if (!away) {
      this.#awaySince = undefined;
      this.#cancelPending();
      this.#set(undefined);
      return;
    }
    if (this.#awaySince !== undefined) return;
    this.#awaySince = at;
    const focus = this.#focus;
    if (!focus || at - focus.since < this.#dwellMs) return;
    const expiresAt = at + this.#ttlMs;
    if (expiresAt <= this.#now()) return;
    const controller = new AbortController();
    this.#pending = { target: focus.target, controller };
    void this.#resolveTitle(focus.target, controller.signal).then(
      (title) => {
        if (controller.signal.aborted) return;
        this.#pending = undefined;
        if (title === undefined) return;
        this.#set({
          reference: { environmentId: this.#environmentId, ...focus.target },
          title,
          leftAt: at,
          expiresAt,
        });
      },
      () => {
        // Lookup failed (e.g., core disconnected): skip creating a handoff; do not retry, recompute on next departure.
        if (this.#pending?.controller === controller) this.#pending = undefined;
      },
    );
  }

  /** A device opened a terminal via this Host daemon: clear the handoff if it points to this terminal. */
  opened(target: TerminalTarget): void {
    if (this.#pending && sameTarget(this.#pending.target, target)) this.#cancelPending();
    if (this.#handoff && sameTarget(this.#handoff.reference, target)) this.#set(undefined);
  }

  current(): Handoff | undefined {
    return this.#handoff;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Attaches the handoff entry to an Inbox projection source: notifies on changes to either the projection or the handoff. */
  attach<T extends { inbox: TerminalInbox }>(
    source: InboxProjectionSource<T>,
  ): InboxProjectionSource<T> {
    return {
      current: () => {
        const projected = source.current();
        const handoff = this.#handoff;
        if (!projected) return projected;
        if (!handoff) return projected;
        return { ...projected, inbox: { ...projected.inbox, handoff } };
      },
      subscribe: (listener) => {
        const offSource = source.subscribe(listener);
        const offHandoff = this.subscribe(listener);
        return () => {
          offSource();
          offHandoff();
        };
      },
    };
  }

  close(): void {
    this.#cancelPending();
    clearTimeout(this.#expiry);
    this.#listeners.clear();
  }

  #cancelPending() {
    this.#pending?.controller.abort();
    this.#pending = undefined;
  }

  #set(handoff: Handoff | undefined) {
    clearTimeout(this.#expiry);
    this.#expiry = undefined;
    if (!handoff && !this.#handoff) return;
    this.#handoff = handoff;
    if (handoff)
      this.#expiry = setTimeout(
        () => this.#set(undefined),
        Math.max(0, handoff.expiresAt - this.#now()),
      );
    for (const listener of this.#listeners) listener();
  }
}
