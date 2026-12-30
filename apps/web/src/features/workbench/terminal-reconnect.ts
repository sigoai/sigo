import { EnvironmentUpdateRequired, withJitter } from "@sigo/environment/client";

import {
  WebApprovalPending,
  type WebChannelAttachment,
} from "../environment/channel-worker-bridge.ts";
import { RemoteAccessRefused } from "../environment/remote-refusal.ts";
import type { StreamCloseReason } from "../environment/stream-channel-transports.ts";

type ChannelState = ReturnType<WebChannelAttachment["approvalStatus"]>["state"];

/** Why the pane has no stream, as far as this page knows. */
export type WaitCause = "unknown" | "offline" | "approval";

const RETRY_MS = { first: 100, longest: 30_000 };
/**
 * The Host daemon keeps control for a lost client this long (ADR-0095), so until then a try comes at
 * least once a second.
 */
const GRACE_MS = 10_000;
const LONGEST_IN_GRACE_MS = 1_000;
/** A stream that ended sooner than this did not work, so the wait before the next one stays long. */
const WORKED_MS = 5_000;
/** A shorter loss needs no words: the page is back before anyone can read them. */
const QUIET_MS = 3_000;

/**
 * Decides when a pane tries again. Failures in a row make the wait longer, and any sign that it may
 * work now ends the wait.
 */
export class Reconnect {
  readonly #report: (cause: WaitCause) => void;
  readonly #abort = new AbortController();
  #cause: WaitCause = "unknown";
  #delay = RETRY_MS.first;
  #lostAt: number | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #quiet: ReturnType<typeof setTimeout> | undefined;
  /** The loss has lasted long enough to be shown. */
  #shown = false;
  /** What to try next; undefined while a try is running or nothing is lost. */
  #next: (() => void) | undefined;
  #liveSince: number | undefined;

  /** `report` runs once a loss has lasted for some seconds, and when its cause changes after that. */
  constructor(report: (cause: WaitCause) => void) {
    this.#report = report;
    globalThis.addEventListener?.("online", () => this.now(), { signal: this.#abort.signal });
  }

  /** The stream or the mount failed: run `next` after the wait. */
  after(next: () => void): void {
    if (this.#liveSince !== undefined) {
      const worked = performance.now() - this.#liveSince >= WORKED_MS;
      this.#delay = worked ? RETRY_MS.first : Math.min(this.#delay, LONGEST_IN_GRACE_MS);
      this.#liveSince = undefined;
    }
    this.#next = next;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#run(), withJitter(this.#delay));
    this.#lostAt ??= performance.now();
    const inGrace = performance.now() - this.#lostAt < GRACE_MS;
    this.#delay = Math.min(this.#delay * 2, inGrace ? LONGEST_IN_GRACE_MS : RETRY_MS.longest);
    this.#watch();
  }

  /** Something waits to be tried again. */
  get waiting(): boolean {
    return this.#next !== undefined;
  }

  /** Try now instead of after the wait. Does nothing while a try is running. */
  now(): void {
    if (!this.#next || globalThis.document?.hidden) return;
    this.#delay = RETRY_MS.first;
    this.#run();
  }

  /** Wait for `now` only: a page that stays hidden would be refused again. */
  hold(next: () => void): void {
    this.#settle();
    this.#next = next;
  }

  live(): void {
    this.#settle();
    this.#liveSince = performance.now();
  }

  because(cause: WaitCause): void {
    if (this.#cause === cause) return;
    this.#cause = cause;
    if (this.#shown) this.#report(cause);
  }

  /** The state of the channel to the computer, which every pane of the page shares. */
  channel({ status, failure }: ChannelState): void {
    if (status === "pending-approval") this.because("approval");
    else if (status === "live") {
      this.because("unknown");
      this.now();
    } else if (failure === "unreachable") {
      // Without a network the page cannot know anything about the computer.
      this.because(navigator.onLine ? "offline" : "unknown");
    }
  }

  dispose(): void {
    this.#settle();
    this.#abort.abort();
  }

  #run(): void {
    clearTimeout(this.#timer);
    const next = this.#next;
    this.#next = undefined;
    // The try itself can hang, also the first one after `hold`.
    this.#watch();
    next?.();
  }

  #watch(): void {
    this.#quiet ??= setTimeout(() => {
      this.#shown = true;
      this.#report(this.#cause);
    }, QUIET_MS);
  }

  #settle(): void {
    clearTimeout(this.#timer);
    clearTimeout(this.#quiet);
    this.#quiet = undefined;
    this.#lostAt = undefined;
    this.#shown = false;
    this.#next = undefined;
  }
}

/** The reason a stream would have closed with, when the page could not even ask for one. */
export function refusedStream(error: unknown): StreamCloseReason {
  if (error instanceof RemoteAccessRefused) return "revoked";
  if (error instanceof EnvironmentUpdateRequired) return "update-required";
  return error instanceof WebApprovalPending ? "pending-approval" : "closed";
}
