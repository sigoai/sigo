const RECONNECT_INPUT_BYTES = 16 * 1024;
const RECONNECT_INPUT_AGE_MS = 10_000;

export type ReconnectInputFailure = "capacity" | "expired" | "changed";

export const reconnectInputNotice: Readonly<Record<ReconnectInputFailure, string>> = {
  capacity: "Terminal input buffer is full. Queued input was not sent.",
  expired: "Terminal input expired before reconnecting. Queued input was not sent.",
  changed: "Terminal control changed during reconnect. Queued input was not sent.",
};

/** A short-lived, ordered batch of keystrokes which have never been sent upstream. */
export class ReconnectInput {
  readonly #notice: (reason: ReconnectInputFailure) => void;
  readonly #items: Uint8Array[] = [];
  #bytes = 0;
  #expiresAt = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #blocked = false;

  constructor(notice: (reason: ReconnectInputFailure) => void) {
    this.#notice = notice;
  }

  get pending(): boolean {
    return this.#bytes > 0 && Date.now() < this.#expiresAt;
  }

  push(data: Uint8Array): void {
    if (!data.byteLength || this.#blocked || this.#expire()) return;
    if (this.#bytes + data.byteLength > RECONNECT_INPUT_BYTES) {
      this.#fail("capacity");
      return;
    }
    this.#items.push(data);
    this.#bytes += data.byteLength;
    if (!this.#timer) {
      this.#expiresAt = Date.now() + RECONNECT_INPUT_AGE_MS;
      this.#timer = setTimeout(() => this.#fail("expired"), RECONNECT_INPUT_AGE_MS);
    }
  }

  reject(): void {
    if (this.#bytes > 0 && !this.#expire()) this.#fail("changed");
  }

  drain(): Uint8Array {
    // A device can wake and receive the control grant before the expiry timer runs.
    this.#expire();
    const batch = new Uint8Array(this.#bytes);
    let offset = 0;
    for (const item of this.#items) {
      batch.set(item, offset);
      offset += item.byteLength;
    }
    this.reset();
    return batch;
  }

  reset(): void {
    this.discard();
  }

  /** Clear the batch without sending it and return the number of discarded bytes. */
  discard(): number {
    const bytes = this.#bytes;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#items.length = 0;
    this.#bytes = 0;
    this.#expiresAt = 0;
    this.#blocked = false;
    return bytes;
  }

  #expire(): boolean {
    if (this.#bytes === 0 || this.pending) return false;
    this.#fail("expired");
    return true;
  }

  #fail(reason: ReconnectInputFailure) {
    this.reset();
    this.#blocked = true;
    this.#notice(reason);
  }
}
