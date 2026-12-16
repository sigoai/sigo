import type { Session, Stream, StreamOptions } from "@sigo/secure-channel";

type HostMessage =
  | { readonly type: "data"; readonly bytes: Uint8Array }
  | { readonly type: "finished" }
  | { readonly type: "error"; readonly message?: string };

class WorkerProtoStream implements Stream {
  readonly id: number;
  readonly options: Readonly<StreamOptions>;
  readonly messages: AsyncIterable<Uint8Array<ArrayBuffer>>;
  readonly finished: Promise<void>;
  readonly signal: AbortSignal;
  readonly #port: MessagePort;
  readonly #controller = new AbortController();
  readonly #queue: Uint8Array<ArrayBuffer>[] = [];
  readonly #waiters: ((result: IteratorResult<Uint8Array<ArrayBuffer>>) => void)[] = [];
  #ended = false;
  #resolveFinished!: () => void;

  constructor(port: MessagePort, id: number, options: StreamOptions) {
    this.#port = port;
    this.id = id;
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
    port.addEventListener("message", (event: MessageEvent<unknown>) => {
      const data = event.data as HostMessage | undefined;
      if (!data || typeof data !== "object") return;
      if (data.type === "data" && data.bytes instanceof Uint8Array)
        this.#push(new Uint8Array(data.bytes));
      else if (data.type === "finished") this.#end();
      else if (data.type === "error")
        this.#fail(new Error(data.message ?? "Environment stream failed."));
    });
    port.start();
  }

  #push(bytes: Uint8Array<ArrayBuffer>): void {
    if (this.#ended) return;
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ value: bytes, done: false });
    else this.#queue.push(bytes);
  }

  #next(): Promise<IteratorResult<Uint8Array<ArrayBuffer>>> {
    const bytes = this.#queue.shift();
    if (bytes) return Promise.resolve({ value: bytes, done: false });
    if (this.#ended) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  #end(): void {
    if (this.#ended) return;
    this.#ended = true;
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true });
    this.#port.close();
    this.#resolveFinished();
  }

  #fail(error: Error): void {
    if (!this.#controller.signal.aborted) this.#controller.abort(error);
    this.#end();
  }

  async send(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    if (this.#ended) throw new Error("Environment stream closed.");
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated MessagePort channel takes no targetOrigin argument.
    this.#port.postMessage({ type: "send", bytes });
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

export function createWorkerProtoSession(
  openPort: (options: StreamOptions) => MessagePort,
  lifetime: AbortSignal,
): Session {
  let closed = false;
  let nextId = 1;
  const streams = new Set<WorkerProtoStream>();
  let resolveClosed!: (error: Error) => void;
  const closedPromise = new Promise<Error>((resolve) => {
    resolveClosed = resolve;
  });

  function close(reason?: Error): void {
    if (closed) return;
    closed = true;
    const error = reason ?? new Error("Environment session closed.");
    for (const stream of streams) stream.reset();
    streams.clear();
    lifetime.removeEventListener("abort", onAbort);
    resolveClosed(error);
  }

  function onAbort(): void {
    close(
      lifetime.reason instanceof Error ? lifetime.reason : new Error("Environment session closed."),
    );
  }
  lifetime.addEventListener("abort", onAbort, { once: true });
  if (lifetime.aborted) onAbort();

  return {
    authenticated: Promise.resolve(),
    closed: closedPromise,
    reply: new Uint8Array(),
    peerDevice: undefined,
    openStream(options: StreamOptions): Stream {
      if (closed) throw new Error("Environment session closed.");
      const id = nextId;
      nextId += 2;
      const stream = new WorkerProtoStream(openPort(options), id, options);
      streams.add(stream);
      void stream.finished.then(() => streams.delete(stream));
      return stream;
    },
    onStream() {
      return () => {};
    },
    close,
  };
}
