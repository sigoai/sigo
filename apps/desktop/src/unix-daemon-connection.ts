import {
  createDaemonRpcClient,
  EnvironmentService,
  isDaemonRpcError,
  type DaemonRpcClient,
  type MessageInit,
  type ProtoMessage,
  type ProtoMethodSpec,
} from "@sigo/daemon-protocol";
import { environmentHello, type DaemonUnavailableReason } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  openLocalSession,
  type Carrier,
  type Session,
  type Stream,
  type StreamOptions,
} from "@sigo/secure-channel";

import {
  reconnectDelay,
  servingHello,
  unavailableReason,
  type DaemonConnectionState,
} from "./daemon-connection-state.ts";
import { readDaemonStartupFailure } from "./daemon-health.ts";
import { negotiateUnixProtoHello, type DesktopProtoHelloResult } from "./daemon-protocol.ts";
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
   * How long (ms) a lost Host daemon still counts as in service, and how long a first connection may take,
   * before the state becomes `unavailable`. Defaults to 10_000 ms.
   */
  readonly graceMs?: number;
  /** Default RPC deadline in ms (defaults to 10_000 ms). */
  readonly rpcDeadlineMs?: number;
}

interface OpenSession {
  readonly session: Session;
  readonly rpc: DaemonRpcClient;
  close(): void;
}

interface ActiveSession extends OpenSession {
  readonly hello: DesktopProtoHelloResult;
}

const DEFAULT_GRACE_MS = 10_000;
const DEFAULT_RPC_DEADLINE_MS = 10_000;
/** A connection that ends sooner than this does not reset the reconnect backoff. */
const STABLE_CONNECTION_MS = 1_000;

/** Wait for `ms`, or less when `signal` aborts. */
function pauseFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

/**
 * Desktop's only connection to the Rust Host daemon: one persistent Unix domain socket mux (plaintext, peer
 * credentials + process start time, no Noise) shared by every main-process RPC and renderer-bridged stream.
 *
 * Nothing runs while it is connected: the end of the socket starts the reconnect loop, so a planned restart is
 * followed within milliseconds. Only `pause` (an explicit offline or removed intent) stops reconnecting.
 */
export class DesktopUnixDaemonConnection {
  readonly #stateDirectory: string;
  readonly #appVersion: string;
  readonly #openCarrier: DesktopUnixCarrierFactory;
  readonly #graceMs: number;
  readonly #rpcDeadlineMs: number;
  readonly #lifetime = new AbortController();
  readonly #stateListeners = new Set<
    (state: DaemonConnectionState, previous: DaemonConnectionState) => void
  >();
  readonly #unreachableListeners = new Set<(reason: DaemonUnavailableReason) => void>();

  #state: DaemonConnectionState = { status: "connecting" };
  #active: ActiveSession | undefined;
  #run: AbortController | undefined;
  #update: EnvironmentUpdateRequired | undefined;
  #generation = 0;
  #attempt = 0;
  #lastFailure: DaemonUnavailableReason = "not_running";
  #graceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: DesktopUnixDaemonConnectionOptions) {
    this.#stateDirectory = options.stateDirectory;
    this.#appVersion = options.appVersion ?? "0.0.0";
    this.#openCarrier = options.openCarrier ?? createDesktopUnixSocketCarrier;
    this.#graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
    this.#rpcDeadlineMs = options.rpcDeadlineMs ?? DEFAULT_RPC_DEADLINE_MS;
  }

  get stateDirectory(): string {
    return this.#stateDirectory;
  }

  get state(): DaemonConnectionState {
    return this.#state;
  }

  /** Whether the Host daemon counts as in service; stays true while a planned restart reconnects. */
  get serving(): boolean {
    return servingHello(this.#state) !== undefined;
  }

  onStateChange(
    listener: (state: DaemonConnectionState, previous: DaemonConnectionState) => void,
  ): () => void {
    this.#stateListeners.add(listener);
    return () => this.#stateListeners.delete(listener);
  }

  /** Subscribe to failed attempts, so a controller can install or spawn a Host daemon in response. */
  onUnreachable(listener: (reason: DaemonUnavailableReason) => void): () => void {
    this.#unreachableListeners.add(listener);
    return () => this.#unreachableListeners.delete(listener);
  }

  /** Wait until the Host daemon is in service, or reject when `signal` (or the connection lifetime) aborts. */
  async whenServing(signal: AbortSignal): Promise<void> {
    await this.#waitFor(() => this.serving || undefined, signal);
  }

  /** Connect and keep reconnecting. Resumes a paused connection; otherwise does nothing when already running. */
  start(): void {
    if (this.#run || this.#lifetime.signal.aborted) return;
    const run = new AbortController();
    this.#run = run;
    this.#attempt = 0;
    this.#startGrace();
    this.#setState({ status: "connecting" });
    void this.#connectLoop(run.signal);
  }

  /** Close the socket and stop reconnecting until `start` is called again. */
  pause(): void {
    if (this.#state.status === "paused") return;
    this.#halt(new Error("The Host daemon connection is paused."));
    const startupHealth = readDaemonStartupFailure(this.#stateDirectory);
    this.#setState({ status: "paused", ...(startupHealth && { startupHealth }) });
  }

  /**
   * Begin a new startup period without a connection: fast attempts again, and time to answer before
   * `unavailable`. Called once a Host daemon has been installed.
   */
  restart(): void {
    if (this.#active || this.#lifetime.signal.aborted) return;
    this.#halt(new Error("The Host daemon connection is starting again."));
    this.start();
  }

  /** Permanently close the connection. */
  close(): void {
    if (this.#lifetime.signal.aborted) return;
    const reason = new Error("Desktop Unix daemon connection closed.");
    this.#lifetime.abort(reason);
    this.#halt(reason);
    this.#setState({ status: "paused" });
  }

  /** Ensure a negotiated Unix mux session is open and return its `Hello` result. */
  async hello(signal: AbortSignal): Promise<DesktopProtoHelloResult> {
    return (await this.#ensureSession(signal)).hello;
  }

  /** Call `EnvironmentService/Status` over the shared Unix socket mux (retrying across restart). */
  status(signal: AbortSignal): Promise<DaemonStatusResponse> {
    return this.unary(EnvironmentService.method.status, {}, signal);
  }

  /** Call `EnvironmentService/Diagnostics` over the shared Unix socket mux (retrying across restart). */
  diagnostics(signal: AbortSignal): Promise<DaemonDiagnosticsResponse> {
    return this.unary(EnvironmentService.method.diagnostics, {}, signal);
  }

  /**
   * Call any unary Protobuf RPC over the shared Unix socket mux. A lost connection retries the call once the
   * Host daemon is back; an RPC error, including a missed deadline, belongs to this call only.
   */
  async unary<I extends ProtoMessage, O extends ProtoMessage>(
    method: ProtoMethodSpec<I, O, "unary">,
    input: MessageInit<I> | I,
    signal: AbortSignal,
  ): Promise<O> {
    for (let attempt = 0; ; attempt += 1) {
      const active = await this.#ensureSession(signal);
      try {
        return await active.rpc.unary(method, input, {
          signal,
          deadlineMs: this.#rpcDeadlineMs,
        });
      } catch (error: unknown) {
        if (signal.aborted || isDaemonRpcError(error)) throw error;
        // The socket usually ended too. Otherwise only this stream was reset: try again on the same connection.
        const waiting = new AbortController();
        await Promise.race([
          active.session.closed,
          pauseFor(reconnectDelay(attempt), AbortSignal.any([signal, waiting.signal])),
        ]).finally(() => waiting.abort());
      }
    }
  }

  /** Open a new mux stream on the single shared Unix socket session (for bridged renderer traffic). */
  async openStream(options: StreamOptions, signal: AbortSignal): Promise<Stream> {
    return (await this.session(signal)).openStream(options);
  }

  /** Return the active shared Unix mux `Session` (establishing or reconnecting if needed). */
  async session(signal: AbortSignal): Promise<Session> {
    return (await this.#ensureSession(signal)).session;
  }

  /**
   * Whether a Host daemon still answers: a call on the open connection, or else the outcome of the next attempt.
   * Used after stopping the managed service, when another Host daemon may hold the state directory.
   */
  async answers(signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    // A refused daemon has no session to call, so ask again on a new socket.
    if (this.#state.status === "incompatible") this.restart();
    this.start();
    const active = this.#active;
    if (active) {
      try {
        await active.rpc.unary(
          EnvironmentService.method.status,
          {},
          { signal, deadlineMs: this.#rpcDeadlineMs },
        );
        return true;
      } catch (error: unknown) {
        signal.throwIfAborted();
        if (isDaemonRpcError(error)) return true;
        active.close();
        await this.#waitFor(() => this.#active !== active || undefined, signal);
      }
    }
    let unreachable = false;
    const stopListening = this.onUnreachable(() => {
      unreachable = true;
    });
    try {
      return await this.#waitFor(() => {
        if (unreachable) return false;
        return this.#active || this.#state.status === "incompatible" ? true : undefined;
      }, signal);
    } finally {
      stopListening();
    }
  }

  async #ensureSession(signal: AbortSignal): Promise<ActiveSession> {
    signal.throwIfAborted();
    if (this.#state.status !== "paused") this.start();
    return this.#waitFor(() => {
      if (this.#active) return this.#active;
      if (this.#state.status === "paused") throw new Error("The Host daemon connection is paused.");
      if (this.#state.status === "incompatible" && this.#update) throw this.#update;
      return undefined;
    }, signal);
  }

  /** Resolve with the first defined value of `read`, evaluated now and after every state change or failed attempt. */
  #waitFor<Value>(read: () => Value | undefined, signal: AbortSignal): Promise<Value> {
    const active = AbortSignal.any([signal, this.#lifetime.signal]);
    return new Promise<Value>((resolve, reject) => {
      const settle = (finish: () => void) => {
        for (const stop of stopListening) stop();
        active.removeEventListener("abort", onAbort);
        finish();
      };
      const onAbort = () => settle(() => reject(active.reason));
      const check = () => {
        if (active.aborted) return onAbort();
        try {
          const value = read();
          if (value !== undefined) settle(() => resolve(value));
        } catch (error: unknown) {
          settle(() => reject(error));
        }
      };
      const stopListening = [this.onStateChange(check), this.onUnreachable(check)];
      active.addEventListener("abort", onAbort, { once: true });
      check();
    });
  }

  async #connectLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const openedAt = Date.now();
      try {
        const opened = await this.#open(signal);
        try {
          await this.#serve(opened, signal);
        } finally {
          opened.close();
        }
        if (Date.now() - openedAt >= STABLE_CONNECTION_MS) this.#attempt = 0;
      } catch (error: unknown) {
        if (signal.aborted) return;
        this.#lastFailure = unavailableReason(error);
        for (const listener of this.#unreachableListeners) listener(this.#lastFailure);
      }
      const wait = reconnectDelay(this.#attempt);
      this.#attempt += 1;
      await pauseFor(wait, signal);
    }
  }

  async #open(signal: AbortSignal): Promise<OpenSession> {
    const carrierAbort = new AbortController();
    try {
      const carrier = await this.#openCarrier(
        this.#stateDirectory,
        AbortSignal.any([signal, carrierAbort.signal]),
      );
      const session = await openLocalSession(carrier, "initiator");
      const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      return {
        session,
        rpc,
        close() {
          rpc.dispose();
          session.close();
          carrierAbort.abort();
        },
      };
    } catch (error: unknown) {
      carrierAbort.abort();
      throw error;
    }
  }

  /** Negotiate on a new socket, then hold it until it ends. */
  async #serve(opened: OpenSession, signal: AbortSignal): Promise<void> {
    let hello: DesktopProtoHelloResult;
    try {
      hello = await negotiateUnixProtoHello(
        opened.rpc,
        environmentHello(this.#appVersion),
        signal,
        this.#rpcDeadlineMs,
      );
    } catch (error: unknown) {
      if (!(error instanceof EnvironmentUpdateRequired) || signal.aborted) throw error;
      this.#clearGrace();
      this.#update = error;
      this.#setState({
        status: "incompatible",
        updateTarget: error.action === "update_client" ? "client" : "daemon",
        ...(error.daemonVersion !== undefined && { daemonVersion: error.daemonVersion }),
      });
      // The refused socket ends when that Host daemon is replaced, which is when to negotiate again.
      await opened.session.closed;
      if (!signal.aborted) this.#startGrace();
      return;
    }
    signal.throwIfAborted();
    const active: ActiveSession = { ...opened, hello };
    this.#active = active;
    this.#update = undefined;
    this.#clearGrace();
    this.#generation += 1;
    this.#setState({ status: "connected", hello, generation: this.#generation });
    await opened.session.closed;
    if (this.#active !== active) return;
    this.#active = undefined;
    const graceDeadline = this.#startGrace();
    this.#setState({ status: "reconnecting", graceDeadline, lastHello: hello });
  }

  #halt(reason: Error): void {
    const run = this.#run;
    const active = this.#active;
    this.#run = undefined;
    this.#active = undefined;
    this.#clearGrace();
    run?.abort(reason);
    active?.close();
  }

  #startGrace(): number {
    this.#clearGrace();
    this.#graceTimer = setTimeout(() => {
      this.#graceTimer = undefined;
      const startupHealth = readDaemonStartupFailure(this.#stateDirectory);
      this.#setState({
        status: "unavailable",
        reason: this.#lastFailure,
        ...(startupHealth && { startupHealth }),
      });
    }, this.#graceMs);
    return Date.now() + this.#graceMs;
  }

  #clearGrace(): void {
    clearTimeout(this.#graceTimer);
    this.#graceTimer = undefined;
  }

  #setState(next: DaemonConnectionState): void {
    const previous = this.#state;
    if (
      previous.status === next.status &&
      (next.status === "paused" || next.status === "connecting")
    )
      return;
    this.#state = next;
    for (const listener of this.#stateListeners) listener(next, previous);
  }
}
