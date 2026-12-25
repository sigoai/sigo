import { withJitter } from "@sigo/environment/client";

const FIRST_MS = 1_000;
const LONGEST_MS = 30_000;
/**
 * The Host daemon keeps control for a lost client this long (ADR-0095), so until then a try comes at
 * least once a second.
 */
const GRACE_MS = 10_000;
/** A stream that ended sooner than this did not work, so the wait before the next one stays long. */
const WORKED_MS = 5_000;

/** Decides how long a terminal waits before it opens its stream again. */
export class TerminalRetryDelay {
  #delay = FIRST_MS;
  #lostAt: number | undefined;
  #liveSince: number | undefined;

  live(): void {
    this.#liveSince ??= Date.now();
  }

  /** The stream was lost, or a try to open it failed. Returns the wait before the next try. */
  next(): number {
    const now = Date.now();
    if (this.#liveSince !== undefined && now - this.#liveSince >= WORKED_MS) this.reset();
    this.#liveSince = undefined;
    this.#lostAt ??= now;
    const wait = this.#delay;
    if (now - this.#lostAt >= GRACE_MS) this.#delay = Math.min(wait * 2, LONGEST_MS);
    return withJitter(wait);
  }

  /** Something changed that may have repaired the stream, so the next waits are short again. */
  reset(): void {
    this.#delay = FIRST_MS;
    this.#lostAt = undefined;
    this.#liveSince = undefined;
  }
}
