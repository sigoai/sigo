// Output rate limit for the data channel (ADR-0028 mount policy): the client declares bytes/sec
// with a budget record, and Host daemon delays forwarding terminal output accordingly. Token bucket with
// 1-second capacity; overflow requests queue FIFO without dropping or reordering bytes, just slower.
// Which terminals stay mounted is decided by the client mount policy (all in the current Space, plus
// the 8 most recently visited); when combined mounts exceed the budget, each mount takes turns drawing
// quota in arrival order so frames stay complete without stalling the stream.

export class OutputBudget {
  readonly #bytesPerSecond: number;
  #tokens: number;
  #at: number;
  #turn: Promise<void> = Promise.resolve();

  constructor(bytesPerSecond: number) {
    this.#bytesPerSecond = bytesPerSecond;
    this.#tokens = bytesPerSecond;
    this.#at = Date.now();
  }

  /** Wait until `bytes` more bytes can be sent; rejects with `signal.reason` when aborted. */
  take(bytes: number, signal: AbortSignal): Promise<void> {
    const turn = this.#turn.then(() => this.#wait(bytes, signal));
    this.#turn = turn.catch(() => undefined);
    return turn;
  }

  async #wait(bytes: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const now = Date.now();
    this.#tokens = Math.min(
      this.#bytesPerSecond,
      this.#tokens + ((now - this.#at) * this.#bytesPerSecond) / 1000,
    );
    this.#at = now;
    this.#tokens -= bytes;
    if (this.#tokens >= 0) return;
    const ms = Math.ceil((-this.#tokens * 1000) / this.#bytesPerSecond);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      }, ms);
      const abort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
    });
  }
}
