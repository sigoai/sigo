import { setTimeout as delay } from "node:timers/promises";

import {
  createDaemonRpcClient,
  EnvironmentService,
  isDaemonRpcError,
  StatusCode,
  type DaemonRpcClient,
  type MessageInit,
  type ProtoMessage,
  type ProtoMethodSpec,
} from "@sigo/daemon-protocol";
import {
  environmentHello,
  hostDaemonStatusSchema,
  type HostDaemonHolder,
} from "@sigo/environment/contract";
import {
  EnvironmentHelloRefused,
  EnvironmentUpdateRequired,
} from "@sigo/environment/protocol-session";
import {
  openLocalSession,
  type Carrier,
  type Session,
  type Stream,
  type StreamOptions,
} from "@sigo/secure-channel";

import {
  InvalidProtoHelloError,
  negotiateUnixProtoHello,
  type DesktopProtoHelloResult,
} from "./daemon-protocol.ts";
import { createDesktopUnixSocketCarrier } from "./unix-socket-carrier.ts";

type ProtoOutput<M> = M extends ProtoMethodSpec<infer _I, infer O> ? O : never;

export type DaemonStatusResponse = ProtoOutput<typeof EnvironmentService.method.status>;
export type DaemonDiagnosticsResponse = ProtoOutput<typeof EnvironmentService.method.diagnostics>;

export type DesktopUnixCarrierFactory = (
  stateDirectory: string,
  signal: AbortSignal,
) => Carrier | Promise<Carrier>;

export interface DesktopUnixDaemonConnectionOptions {
  readonly stateDirectory: string;
  readonly appVersion?: string;
  /** Optional carrier factory override (defaults to verified Unix domain socket carrier). */
  readonly openCarrier?: DesktopUnixCarrierFactory;
  /**
   * Grace window (ms) during which a dropped daemon socket reconnects silently without flipping
   * `serving` to `false` or alerting the renderer (AC4). Defaults to 10_000 ms.
   */
  readonly silentReconnectGraceMs?: number;
  /** Default RPC deadline in ms (defaults to 10_000 ms). */
  readonly rpcDeadlineMs?: number;
}

interface ActiveSession {
  readonly session: Session;
  readonly rpc: DaemonRpcClient;
  readonly hello: DesktopProtoHelloResult;
  readonly carrierAbort: AbortController;
}

const RECONNECT_DELAYS_MS = [25, 50, 100, 200, 400, 800, 1_000] as const;
const DEFAULT_SILENT_RECONNECT_GRACE_MS = 10_000;
const DEFAULT_RPC_DEADLINE_MS = 10_000;

function isTerminalProtocolError(error: unknown): boolean {
  return (
    error instanceof EnvironmentUpdateRequired ||
    error instanceof EnvironmentHelloRefused ||
    error instanceof InvalidProtoHelloError ||
    (isDaemonRpcError(error) && error.status !== StatusCode.DEADLINE_EXCEEDED)
  );
}

function holderFromDescriptor(
  descriptor: DaemonStatusResponse["daemon"],
): HostDaemonHolder | undefined {
  if (!descriptor) return undefined;
  const parsed = hostDaemonStatusSchema.safeParse({
    host: descriptor.host,
    pid: descriptor.pid,
    startedAt: descriptor.startedAtMs,
  });
  return parsed.success ? parsed.data : undefined;
}

/**
 * Persistent main-process connection to the Rust Host daemon over its local Unix domain socket
 * (plaintext mux, peer credentials + process start time, no Noise).
 *
 * All main-process RPCs and renderer-bridged streams multiplex onto this single shared `Session`.
 * On daemon restart, reconnects automatically with fast backoff and suppresses disconnect notices
 * during the silent reconnect grace window.
 */
export class DesktopUnixDaemonConnection {
  readonly #stateDirectory: string;
  readonly #appVersion: string;
  readonly #openCarrier: DesktopUnixCarrierFactory;
  readonly #silentReconnectGraceMs: number;
  readonly #rpcDeadlineMs: number;
  readonly #lifetime = new AbortController();
  readonly #servingListeners = new Set<(serving: boolean) => void>();
  readonly #reconnectListeners = new Set<() => void>();
  readonly #servingWaiters = new Set<() => void>();

  #active: ActiveSession | undefined;
  #connecting: Promise<ActiveSession> | undefined;
  #serving = false;
  #hadConnection = false;
  #monitoring = false;
  #reconnecting = false;
  #graceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: DesktopUnixDaemonConnectionOptions) {
    this.#stateDirectory = options.stateDirectory;
    this.#appVersion = options.appVersion ?? "0.0.0";
    this.#openCarrier = options.openCarrier ?? createDesktopUnixSocketCarrier;
    this.#silentReconnectGraceMs =
      options.silentReconnectGraceMs ?? DEFAULT_SILENT_RECONNECT_GRACE_MS;
    this.#rpcDeadlineMs = options.rpcDeadlineMs ?? DEFAULT_RPC_DEADLINE_MS;
  }

  get stateDirectory(): string {
    return this.#stateDirectory;
  }

  get serving(): boolean {
    return this.#serving;
  }

  /** Subscribe to serving-state transitions (stays `true` across fast silent daemon restarts). */
  onServingChange(listener: (serving: boolean) => void): () => void {
    this.#servingListeners.add(listener);
    return () => this.#servingListeners.delete(listener);
  }

  /** Subscribe to successful reconnect completions after a previous Unix socket closed. */
  onReconnect(listener: () => void): () => void {
    this.#reconnectListeners.add(listener);
    return () => this.#reconnectListeners.delete(listener);
  }

  /** Wait until connected and serving, or reject if `signal` (or connection lifetime) aborts. */
  whenServing(signal: AbortSignal): Promise<void> {
    if (this.#serving) return Promise.resolve();
    const active = AbortSignal.any([signal, this.#lifetime.signal]);
    if (active.aborted) return Promise.reject(active.reason);
    return new Promise<void>((resolve, reject) => {
      const release = () => {
        this.#servingWaiters.delete(release);
        active.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => {
        this.#servingWaiters.delete(release);
        reject(active.reason);
      };
      this.#servingWaiters.add(release);
      active.addEventListener("abort", abort, { once: true });
    });
  }

  /** Begin background connection and automatic silent reconnect monitoring. */
  start(): void {
    if (this.#monitoring || this.#lifetime.signal.aborted) return;
    this.#monitoring = true;
    void this.#connectLoop();
  }

  /** Permanently close the Unix socket session and stop reconnecting. */
  close(): void {
    if (this.#lifetime.signal.aborted) return;
    this.#clearGraceTimer();
    this.#lifetime.abort(new Error("Desktop Unix daemon connection closed."));
    const current = this.#active;
    this.#active = undefined;
    if (current) {
      current.rpc.dispose();
      current.session.close(new Error("Desktop closing."));
      current.carrierAbort.abort();
    }
    this.#setServing(false);
  }

  /** Ensure a negotiated Unix mux session is open and return its `Hello` result. */
  async hello(signal: AbortSignal): Promise<DesktopProtoHelloResult> {
    const active = await this.#ensureSession(signal);
    return active.hello;
  }

  /** Call `EnvironmentService/Status` over the shared Unix socket mux (retrying across restart). */
  async status(signal: AbortSignal): Promise<DaemonStatusResponse> {
    return this.#callWithRetry(
      (rpc, callSignal) =>
        rpc.unary(
          EnvironmentService.method.status,
          {},
          { signal: callSignal, deadlineMs: this.#rpcDeadlineMs },
        ),
      signal,
    );
  }

  /** Call any unary Protobuf RPC over the shared Unix socket mux (retrying across restart). */
  unary<I extends ProtoMessage, O extends ProtoMessage>(
    method: ProtoMethodSpec<I, O, "unary">,
    input: MessageInit<I> | I,
    signal: AbortSignal,
  ): Promise<O> {
    return this.#callWithRetry(
      (rpc, callSignal) =>
        rpc.unary(method, input, { signal: callSignal, deadlineMs: this.#rpcDeadlineMs }),
      signal,
    );
  }

  /** Call `EnvironmentService/Diagnostics` over the shared Unix socket mux (retrying across restart). */
  async diagnostics(signal: AbortSignal): Promise<DaemonDiagnosticsResponse> {
    return this.#callWithRetry(
      (rpc, callSignal) =>
        rpc.unary(
          EnvironmentService.method.diagnostics,
          {},
          { signal: callSignal, deadlineMs: this.#rpcDeadlineMs },
        ),
      signal,
    );
  }

  /** Read the serving daemon's `HostDaemonHolder` over the Unix socket without loopback HTTP. */
  async holder(signal: AbortSignal): Promise<HostDaemonHolder | undefined> {
    const reply = await this.status(signal);
    return holderFromDescriptor(reply.daemon);
  }

  /** Open a new mux stream on the single shared Unix socket session (for bridged renderer traffic). */
  async openStream(options: StreamOptions, signal: AbortSignal): Promise<Stream> {
    const active = await this.#ensureSession(signal);
    return active.session.openStream(options);
  }

  /** Return the active shared Unix mux `Session` (establishing or reconnecting if needed). */
  async session(signal: AbortSignal): Promise<Session> {
    const active = await this.#ensureSession(signal);
    return active.session;
  }

  async #callWithRetry<T>(
    operation: (rpc: DaemonRpcClient, signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T> {
    const combined = AbortSignal.any([signal, this.#lifetime.signal]);
    let attempt = 0;
    while (true) {
      combined.throwIfAborted();
      const active = await this.#ensureSession(combined);
      try {
        return await operation(active.rpc, combined);
      } catch (error: unknown) {
        if (combined.aborted || isTerminalProtocolError(error)) throw error;
        if (this.#active === active) {
          this.#handleSessionClosed(active);
        }
        const waitMs = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]!;
        attempt += 1;
        await delay(waitMs, undefined, { signal: combined });
      }
    }
  }

  async #ensureSession(signal: AbortSignal): Promise<ActiveSession> {
    const combined = AbortSignal.any([signal, this.#lifetime.signal]);
    combined.throwIfAborted();
    if (this.#active) return this.#active;

    let attempt = 0;
    while (true) {
      combined.throwIfAborted();
      try {
        return await this.#connectOnce(combined);
      } catch (error: unknown) {
        if (combined.aborted || isTerminalProtocolError(error)) throw error;
        const waitMs = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]!;
        attempt += 1;
        await delay(waitMs, undefined, { signal: combined });
      }
    }
  }

  #connectOnce(signal: AbortSignal): Promise<ActiveSession> {
    if (this.#active) return Promise.resolve(this.#active);
    if (!this.#connecting) {
      const pending = this.#establish().finally(() => {
        if (this.#connecting === pending) this.#connecting = undefined;
      });
      this.#connecting = pending;
    }
    return this.#raceAbort(this.#connecting, signal);
  }

  async #raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) throw signal.reason;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  async #establish(): Promise<ActiveSession> {
    this.#lifetime.signal.throwIfAborted();
    const carrierAbort = new AbortController();
    const connectSignal = AbortSignal.any([this.#lifetime.signal, carrierAbort.signal]);
    let session: Session | undefined;
    let rpc: DaemonRpcClient | undefined;
    try {
      const carrier = await this.#openCarrier(this.#stateDirectory, connectSignal);
      session = await openLocalSession(carrier, "initiator");
      rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      const hello = await negotiateUnixProtoHello(
        rpc,
        environmentHello(this.#appVersion),
        connectSignal,
        this.#rpcDeadlineMs,
      );
      if (this.#lifetime.signal.aborted) {
        rpc.dispose();
        session.close();
        throw this.#lifetime.signal.reason;
      }
      const active: ActiveSession = { session, rpc, hello, carrierAbort };
      this.#active = active;
      this.#clearGraceTimer();
      const wasReconnect = this.#hadConnection;
      this.#hadConnection = true;
      this.#setServing(true);

      void session.closed.then(() => this.#handleSessionClosed(active));
      if (wasReconnect) {
        for (const listener of this.#reconnectListeners) listener();
      }
      return active;
    } catch (error: unknown) {
      rpc?.dispose();
      session?.close();
      carrierAbort.abort();
      throw error;
    }
  }

  #handleSessionClosed(closed: ActiveSession): void {
    if (this.#active !== closed) return;
    this.#active = undefined;
    closed.rpc.dispose();
    closed.carrierAbort.abort();
    if (this.#lifetime.signal.aborted) return;

    // Keep `serving` true during the silent reconnect grace window so daemon restarts do not flash
    // disconnect notices in the renderer.
    if (this.#serving && !this.#graceTimer) {
      this.#graceTimer = setTimeout(() => {
        this.#graceTimer = undefined;
        if (!this.#active && !this.#lifetime.signal.aborted) {
          this.#setServing(false);
        }
      }, this.#silentReconnectGraceMs);
    }

    if (this.#monitoring) {
      void this.#connectLoop();
    }
  }

  async #connectLoop(): Promise<void> {
    if (this.#reconnecting || this.#lifetime.signal.aborted) return;
    this.#reconnecting = true;
    try {
      let attempt = 0;
      while (!this.#active && !this.#lifetime.signal.aborted) {
        try {
          await this.#connectOnce(this.#lifetime.signal);
          return;
        } catch (error: unknown) {
          if (this.#lifetime.signal.aborted) return;
          if (isTerminalProtocolError(error)) {
            this.#clearGraceTimer();
            this.#setServing(false);
            return;
          }
          const waitMs = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]!;
          attempt += 1;
          await delay(waitMs, undefined, { signal: this.#lifetime.signal }).catch(() => undefined);
        }
      }
    } finally {
      this.#reconnecting = false;
    }
  }

  #clearGraceTimer(): void {
    if (this.#graceTimer) {
      clearTimeout(this.#graceTimer);
      this.#graceTimer = undefined;
    }
  }

  #setServing(next: boolean): void {
    if (this.#serving === next) return;
    this.#serving = next;
    if (next) {
      for (const release of this.#servingWaiters) release();
      this.#servingWaiters.clear();
    }
    for (const listener of this.#servingListeners) listener(next);
  }
}
