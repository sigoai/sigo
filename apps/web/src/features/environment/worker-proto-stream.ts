import { EnvironmentRequestUnsent } from "@sigo/daemon-protocol";
import type { Stream, StreamOptions } from "@sigo/secure-channel";

type HostMessage =
  | { readonly type: "sent" }
  | { readonly type: "data"; readonly bytes: Uint8Array }
  | { readonly type: "finished" }
  | {
      readonly type: "error";
      readonly message?: string;
      readonly code?: string;
      readonly unsent?: boolean;
    };

interface Waiter {
  resolve(result: IteratorResult<Uint8Array<ArrayBuffer>>): void;
  reject(error: unknown): void;
}

/** Page end of one raw mux stream that the channel Worker serves over a dedicated MessagePort. */
export class WorkerProtoStream implements Stream {
  readonly id: number;
  readonly options: Readonly<StreamOptions>;
  readonly messages: AsyncIterable<Uint8Array<ArrayBuffer>>;
  readonly finished: Promise<void>;
  readonly signal: AbortSignal;
  readonly #port: MessagePort;
  readonly #controller = new AbortController();
  readonly #queue: Uint8Array<ArrayBuffer>[] = [];
  readonly #waiters: Waiter[] = [];
  readonly #sent: Promise<void>;
  #ended = false;
  #resolveFinished!: () => void;
  #resolveSent!: () => void;
  #rejectSent!: (error: unknown) => void;

  constructor(
    port: MessagePort,
    options: StreamOptions,
    readFailure: (code: string | undefined, message: string) => Error,
    isGateError: (error: unknown) => boolean,
  ) {
    this.#port = port;
    this.id = 0;
    this.options = options;
    this.signal = this.#controller.signal;
    this.finished = new Promise<void>((resolve) => {
      this.#resolveFinished = resolve;
    });
    this.messages = {
      [Symbol.asyncIterator]: () => ({
        next: () => this.#next(),
        return: async () => {
          this.reset();
          return { done: true, value: undefined };
        },
      }),
    };
    this.#sent = new Promise((resolve, reject) => {
      this.#resolveSent = resolve;
      this.#rejectSent = reject;
    });
    // A reset before the first send leaves the acknowledgment unobserved.
    this.#sent.catch(() => undefined);
    port.addEventListener("message", (event: MessageEvent<unknown>) => {
      const data = event.data as HostMessage | undefined;
      if (!data || typeof data !== "object") return;
      if (data.type === "sent") this.#resolveSent();
      else if (data.type === "data" && data.bytes instanceof Uint8Array)
        this.#push(new Uint8Array(data.bytes));
      else if (data.type === "finished") this.#end();
      else if (data.type === "error") {
        const failure = readFailure(data.code, data.message ?? "Environment stream failed.");
        this.#fail(
          data.unsent === true && !isGateError(failure)
            ? new EnvironmentRequestUnsent(failure)
            : failure,
        );
      }
    });
    port.addEventListener("close", () =>
      this.#fail(readFailure(undefined, "The Environment channel closed.")),
    );
    port.start();
  }

  #push(bytes: Uint8Array<ArrayBuffer>): void {
    if (this.#ended) return;
    const waiter = this.#waiters.shift();
    if (waiter) waiter.resolve({ value: bytes, done: false });
    else this.#queue.push(bytes);
  }

  #next(): Promise<IteratorResult<Uint8Array<ArrayBuffer>>> {
    const bytes = this.#queue.shift();
    if (bytes) return Promise.resolve({ value: bytes, done: false });
    if (this.signal.aborted) return Promise.reject(this.signal.reason);
    if (this.#ended) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve, reject) => this.#waiters.push({ resolve, reject }));
  }

  #end(): void {
    if (this.#ended) return;
    this.#ended = true;
    const { aborted, reason } = this.signal;
    for (const waiter of this.#waiters.splice(0)) {
      if (aborted) waiter.reject(reason);
      else waiter.resolve({ value: undefined, done: true });
    }
    this.#rejectSent(reason ?? new Error("Environment stream closed."));
    this.#port.close();
    this.#resolveFinished();
  }

  #fail(error: Error): void {
    if (this.#ended) return;
    if (!this.#controller.signal.aborted) this.#controller.abort(error);
    this.#end();
  }

  /** The first send settles once the Worker hands the frame to the live mux stream. */
  async send(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    this.signal.throwIfAborted();
    if (this.#ended) throw new Error("Environment stream closed.");
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated MessagePort channel takes no targetOrigin argument.
    this.#port.postMessage({ type: "send", bytes });
    await this.#sent;
  }

  close(): void {
    if (!this.#ended) {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated MessagePort channel takes no targetOrigin argument.
      this.#port.postMessage({ type: "close" });
    }
  }

  reset(): void {
    if (this.#ended) return;
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated MessagePort channel takes no targetOrigin argument.
    this.#port.postMessage({ type: "reset" });
    if (!this.#controller.signal.aborted)
      this.#controller.abort(new Error("Environment stream reset."));
    this.#end();
  }
}
