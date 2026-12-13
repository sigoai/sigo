// Mount decisions of one terminal stream (ADR-0028, ADR-0049 SIGO-530): whether it leases a Relay mount, when it attaches, whether it
// keeps its screen across remounts, whether it joins background Presize, how it reacts to unmounts and stream ends, and the remount
// backoff. DOM-free and React-free: LocalVtStream is the adapter that feeds it facts (visibility, drawn view, lease state, reasons) and
// performs the DOM, channel, and view work each decision names.
import type { LocalMountEvent } from "./local-channel.ts";

type UnmountReason = Extract<LocalMountEvent, { t: "unmounted" }>["reason"];

/** Backoff for remounting after disconnect. */
const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 8000;

export interface StreamFacts {
  /** Reached through Relay: mounts follow the remote mount policy (SIGO-293). */
  readonly remote: boolean;
  /** Peek observer rather than a layout pane. */
  readonly peek: boolean;
}

/** How a Relay mount lease is taken: prepare on a pending switch (layout panes), and mark visible on lease (a shown Peek). */
export interface LeasePlan {
  readonly prepare: boolean;
  readonly visible: boolean;
}

export type UnmountedPlan =
  | { readonly kind: "remount-later" }
  | { readonly kind: "finish-peek" }
  | {
      readonly kind: "close";
      readonly status: "unavailable" | "closed";
      readonly expireHidden: boolean;
    };

export type EndedPlan =
  | { readonly kind: "clear"; readonly revoked: boolean }
  | { readonly kind: "remount-later" }
  | { readonly kind: "close"; readonly expireHidden: boolean };

export class StreamMountPolicy {
  readonly #facts: StreamFacts;
  #retryDelay = RETRY_MIN_MS;

  constructor(facts: StreamFacts) {
    this.#facts = facts;
  }

  /** Background Presize: local layout panes only (Relay panes mount per policy and wait for first screens on click; Peek follows its holder). */
  get presizes(): boolean {
    return !this.#facts.remote && !this.#facts.peek;
  }

  /** Peek keeps the last screen of a terminal that ends while observed. */
  get retainsFinalScreen(): boolean {
    return this.#facts.peek;
  }

  /** Lease plan for a Relay mount; undefined for local streams, which mount unconditionally. */
  lease(visible: boolean): LeasePlan | undefined {
    if (!this.#facts.remote) return undefined;
    return { prepare: !this.#facts.peek, visible: this.#facts.peek && visible };
  }

  /** Attach right away when not leased, when the policy keeps the terminal mounted, or when the pane is drawn. */
  attachOnStart(facts: { readonly leaseMounted: boolean | undefined; readonly drawing: boolean }) {
    return facts.leaseMounted === undefined || facts.leaseMounted || facts.drawing;
  }

  /** A remounting pane keeps its shown screen until the new mount's first frame arrives (no blank flash, SIGO-293). */
  retainsScreen(facts: {
    readonly screen: boolean;
    readonly view: boolean;
    readonly reconnecting?: boolean;
  }): boolean {
    return (this.#facts.remote || facts.reconnecting === true) && facts.screen && facts.view;
  }

  unmounted(reason: UnmountReason, visible: boolean): UnmountedPlan {
    if (reason === "core_unavailable") return { kind: "remount-later" };
    // Relay mount limit or external unmount: keep the screen and remount later per policy.
    if (this.#facts.remote && (reason === "limit" || reason === "unmounted"))
      return { kind: "remount-later" };
    if (this.#facts.peek && reason === "terminal_ended") return { kind: "finish-peek" };
    return {
      kind: "close",
      status:
        reason === "terminal_unavailable" || reason === "terminal_ended" ? "unavailable" : "closed",
      expireHidden: !visible,
    };
  }

  ended(reason: string, visible: boolean): EndedPlan {
    if (this.#facts.remote && (reason === "access_revoked" || reason === "session_ended"))
      return { kind: "clear", revoked: reason === "access_revoked" };
    if (
      reason === "closed" ||
      reason === "core_changed" ||
      reason === "shutdown" ||
      this.#facts.remote
    )
      return { kind: "remount-later" };
    return { kind: "close", expireHidden: !visible };
  }

  /** Delay before the next remount attempt; doubles up to the cap. */
  nextRetryDelay(): number {
    const delay = this.#retryDelay;
    this.#retryDelay = Math.min(delay * 2, RETRY_MAX_MS);
    return delay;
  }

  /** A first screen arrived: the next remount starts from the shortest delay. */
  firstScreen(): void {
    this.#retryDelay = RETRY_MIN_MS;
  }
}
