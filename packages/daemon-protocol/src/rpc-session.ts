import type { Session, Stream, StreamOptions } from "@sigo/secure-channel";

import { raceAbort } from "./call-scope.ts";
import { isDaemonRpcError } from "./errors.ts";
import { StatusCode } from "./gen/index.ts";
import { createDaemonRpcClient, type DaemonRpcClient } from "./rpc-client.ts";

/** Longest unary wait by default, above the Host daemon's 30 s provider probes. */
export const DEFAULT_UNARY_DEADLINE_MS = 45_000;

type Bytes = Uint8Array<ArrayBuffer>;

/** The call failed before its first request frame reached the live channel, so it is safe to repeat. */
export class EnvironmentRequestUnsent extends Error {
  constructor(cause?: unknown) {
    super("The Environment request was not sent.", { cause });
    this.name = "EnvironmentRequestUnsent";
  }
}

/** Access state that blocks every call to an Environment, owned by the platform's channel. */
export interface DaemonRpcGate {
  /** The error that blocks calls now, if any. */
  current(): Error | undefined;
  /** Observe changes while streams are open; returns an unsubscribe function. */
  observe(listener: () => void): () => void;
}

export interface DaemonRpcSessionOptions {
  /** Open one raw mux stream, waiting for the channel when needed. Its `send` settles once sent. */
  readonly open: (options: StreamOptions, signal: AbortSignal) => Stream | Promise<Stream>;
  readonly gate?: DaemonRpcGate;
  /** Whether an error already explains why calls are blocked, so it is never reported as unsent. */
  readonly isGateError: (error: unknown) => boolean;
  /** Closes the session, for example when the channel attachment ends. */
  readonly signal?: AbortSignal;
}

/**
 * Lifecycle-gated mux session to one Environment, shared by Web, the Desktop renderer, and Mobile.
 * Context clients call `rpc`; stream owners may also use the plain `Session` surface.
 */
export interface DaemonRpcSession extends Session {
  /**
   * Client whose calls report gate errors and `EnvironmentRequestUnsent`. Unary calls default to
   * `DEFAULT_UNARY_DEADLINE_MS`; pass `deadlineMs: 0` for a call that may wait indefinitely.
   */
  readonly rpc: DaemonRpcClient;
  /**
   * Client for a write that must still be wanted when it leaves. `beforeSend` runs once the stream is
   * open, right before the first request frame; an error it throws cancels the call as unsent.
   */
  readonly guardedRpc: (beforeSend: () => void) => DaemonRpcClient;
}

function asError(reason: unknown, fallback: string): Error {
  return reason instanceof Error ? reason : new Error(fallback, { cause: reason });
}

/** A stream usable before its raw mux stream exists, and failed by the session's gate. */
class GatedStream implements Stream {
  readonly id: number;
  readonly options: Readonly<StreamOptions>;
  readonly messages: AsyncIterable<Bytes>;
  readonly finished: Promise<void>;
  readonly signal: AbortSignal;
  readonly #controller = new AbortController();
  readonly #raw: Promise<Stream>;
  #opened: Stream | undefined;
  #sending: Promise<unknown> = Promise.resolve();
  #finish!: () => void;
  #dispatched = false;
  #beforeSend: (() => void) | undefined;

  constructor(id: number, options: StreamOptions, open: DaemonRpcSessionOptions["open"]) {
    this.id = id;
    this.options = options;
    this.signal = this.#controller.signal;
    this.finished = new Promise((resolve) => {
      this.#finish = resolve;
    });
    this.#raw = Promise.resolve().then(() => open(options, this.signal));
    void this.#raw.then(
      (raw) => this.#attach(raw),
      (error: unknown) => this.fail(asError(error, "Environment stream failed.")),
    );
    this.messages = { [Symbol.asyncIterator]: () => this.#read() };
  }

  /** Once handed to the transport, an interrupted write may already have reached its peer. */
  get dispatched(): boolean {
    return this.#dispatched;
  }

  /** Run a check right before the first frame; an error it throws fails the stream. */
  guard(beforeSend: () => void): void {
    this.#beforeSend = beforeSend;
  }

  #checkFirstFrame(): void {
    const check = this.#beforeSend;
    this.#beforeSend = undefined;
    try {
      check?.();
    } catch (error) {
      this.fail(asError(error, "Environment request cancelled."));
      throw error;
    }
  }

  #attach(raw: Stream): void {
    if (this.signal.aborted) {
      raw.reset();
      return;
    }
    this.#opened = raw;
    const onAbort = () => this.fail(asError(raw.signal.reason, "Environment stream failed."));
    if (raw.signal.aborted) onAbort();
    else raw.signal.addEventListener("abort", onAbort, { once: true });
    void raw.finished.then(this.#finish);
  }

  /** Wait for raw stream work, preferring the reason this stream was failed with. */
  async #race<T>(work: Promise<T>): Promise<T> {
    try {
      return await raceAbort(work, this.signal);
    } catch (error) {
      this.signal.throwIfAborted();
      throw error;
    }
  }

  #read(): AsyncIterator<Bytes> {
    let source: AsyncIterator<Bytes> | undefined;
    return {
      next: async () => {
        if (!source) {
          const raw = await this.#race(this.#raw);
          source = raw.messages[Symbol.asyncIterator]();
        }
        return this.#race(source.next());
      },
      return: async () => {
        if (source?.return) await source.return();
        else this.reset();
        return { done: true, value: undefined };
      },
    };
  }

  fail(error: Error): void {
    if (this.signal.aborted) return;
    this.#controller.abort(error);
    this.#opened?.reset();
    this.#finish();
  }

  async send(bytes: Bytes, backgroundTerminal?: boolean): Promise<void> {
    const work = this.#raw.then((raw) => {
      this.signal.throwIfAborted();
      this.#checkFirstFrame();
      this.#dispatched = true;
      return raw.send(bytes, backgroundTerminal);
    });
    this.#sending = work.catch(() => undefined);
    await this.#race(work);
  }

  close(): void {
    void this.#sending
      .then(() => this.#raw)
      .then(
        (raw) => raw.close(),
        () => undefined,
      );
  }

  reset(): void {
    this.fail(new Error("Stream reset."));
  }
}

/** Classify failures by whether the call reached the transport. */
function createGatedClient(
  session: Omit<Session, "openStream"> & { openStream(options: StreamOptions): GatedStream },
  isGateError: (error: unknown) => boolean,
  beforeSend?: () => void,
): DaemonRpcClient {
  function begin() {
    let stream: GatedStream | undefined;
    const client = createDaemonRpcClient(
      {
        ...session,
        openStream(options) {
          const opened = session.openStream(options);
          if (beforeSend) opened.guard(beforeSend);
          stream = opened;
          return opened;
        },
      },
      { acceptServerStreams: false },
    );
    return {
      client,
      report(error: unknown): unknown {
        if (stream?.dispatched || isGateError(error) || error instanceof EnvironmentRequestUnsent)
          return error;
        // A trailer proves the Environment answered, even when it did so before any request frame.
        if (isDaemonRpcError(error) && error.status !== StatusCode.DEADLINE_EXCEEDED) return error;
        return new EnvironmentRequestUnsent(error);
      },
    };
  }

  async function single<T>(run: (client: DaemonRpcClient) => Promise<T>): Promise<T> {
    const call = begin();
    try {
      return await run(call.client);
    } catch (error) {
      throw call.report(error);
    }
  }

  function streaming<T>(run: (client: DaemonRpcClient) => AsyncIterable<T>): AsyncIterable<T> {
    return {
      async *[Symbol.asyncIterator]() {
        const call = begin();
        try {
          yield* run(call.client);
        } catch (error) {
          throw call.report(error);
        }
      },
    };
  }

  const shared = createDaemonRpcClient(session);
  return {
    unary: (method, input, options) =>
      single((client) =>
        client.unary(method, input, { deadlineMs: DEFAULT_UNARY_DEADLINE_MS, ...options }),
      ),
    clientStream: (method, inputs, options) =>
      single((client) => client.clientStream(method, inputs, options)),
    serverStream: (method, input, options) =>
      streaming((client) => client.serverStream(method, input, options)),
    bidiStream: (method, inputs, options) =>
      streaming((client) => client.bidiStream(method, inputs, options)),
    onServerStream: (method, handler) => shared.onServerStream(method, handler),
    dispose: () => shared.dispose(),
  };
}

/** Gate raw mux streams from a platform channel and expose them as one typed RPC session. */
export function createDaemonRpcSession(options: DaemonRpcSessionOptions): DaemonRpcSession {
  const { gate, signal } = options;
  const streams = new Set<GatedStream>();
  let nextId = 1;
  let closeReason: Error | undefined;
  let unobserve: (() => void) | undefined;
  let resolveClosed!: (reason: Error) => void;
  const closed = new Promise<Error>((resolve) => {
    resolveClosed = resolve;
  });

  function release(stream: GatedStream): void {
    streams.delete(stream);
    if (streams.size > 0) return;
    unobserve?.();
    unobserve = undefined;
  }

  function failStreams(error: Error): void {
    for (const stream of streams) {
      stream.fail(error);
      release(stream);
    }
  }

  function onGateChange(): void {
    const blocked = gate?.current();
    if (blocked) failStreams(blocked);
  }

  function close(reason = new Error("Environment session closed.")): void {
    if (closeReason) return;
    closeReason = reason;
    signal?.removeEventListener("abort", onAbort);
    failStreams(reason);
    resolveClosed(reason);
  }

  function onAbort(): void {
    close(asError(signal?.reason, "Environment session closed."));
  }

  const session = {
    authenticated: Promise.resolve(),
    closed,
    reply: new Uint8Array(),
    peerDevice: undefined,
    openStream(streamOptions: StreamOptions): GatedStream {
      const blocked = gate?.current() ?? closeReason;
      if (blocked) throw blocked;
      const stream = new GatedStream(nextId, streamOptions, options.open);
      nextId += 2;
      streams.add(stream);
      void stream.finished.then(() => release(stream));
      unobserve ??= gate?.observe(onGateChange);
      return stream;
    },
    // Raw openers carry only locally opened streams; the channel owner handles peer streams.
    onStream: () => () => {},
    close,
  };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  return {
    ...session,
    rpc: createGatedClient(session, options.isGateError),
    guardedRpc: (beforeSend) => createGatedClient(session, options.isGateError, beforeSend),
  };
}
