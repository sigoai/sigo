import { Agent, request as httpRequest } from "node:http";
import { Readable } from "node:stream";

import {
  issueLocalOwnerToken,
  readLocalCredential,
  type LocalCredential,
} from "@sigo/access/server";
import { type HostDaemonHolder } from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";

import {
  type DesktopProtoCarrierFactory,
  type DesktopProtoHelloResult,
} from "./daemon-protocol.ts";
import { dispatchProtoOwnerRoute } from "./proto-core-routes.ts";
import {
  DesktopUnixDaemonConnection,
  type DaemonDiagnosticsResponse,
  type DaemonStatusResponse,
} from "./unix-daemon-connection.ts";

// Desktop main process acting as a local Host daemon client (ADR-0014, ADR-0072): control-plane
// requests travel over the Rust Host daemon's local Unix domain socket mux, while loopback helpers
// remain available for dev Vite forwarding and legacy loopback WebSocket session cookies.

/** Max wait for Host daemon availability before replying unavailable. */
const SERVING_TIMEOUT_MS = 15_000;

/**
 * Dedicated connection pool for loopback: an explicit Agent bypasses env proxy variables (`NODE_USE_ENV_PROXY` only applies to the global Agent),
 * and keep-alive avoids reconnecting on every keystroke.
 */
const loopbackAgent = new Agent({ keepAlive: true });

/**
 * Send a request over loopback and wrap the reply as a Web `Response` (body stream read on demand). Aborting `signal` or canceling the body destroys the socket,
 * so Host daemon sees the disconnect and releases terminal streams.
 */
export function loopbackFetch(
  url: URL,
  init: { method: string; headers: Record<string, string>; body?: Uint8Array; signal: AbortSignal },
  agent: Agent | false = loopbackAgent,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const headers = { ...init.headers, "Content-Length": String(init.body?.byteLength ?? 0) };
    const outgoing = httpRequest(
      url,
      { method: init.method, headers, agent, signal: init.signal },
      (incoming) => {
        const replyHeaders = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value === undefined) continue;
          for (const item of Array.isArray(value) ? value : [value])
            replyHeaders.append(name, item);
        }
        const status = incoming.statusCode ?? 502;
        const empty = status === 204 || status === 304 || init.method === "HEAD";
        if (empty) incoming.resume();
        resolve(
          new Response(empty ? null : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>), {
            status,
            statusText: incoming.statusMessage ?? "",
            headers: replyHeaders,
          }),
        );
      },
    );
    outgoing.once("error", reject);
    // Keystrokes are 1-2 byte packets: disable Nagle so they are not buffered.
    outgoing.setNoDelay(true);
    outgoing.end(init.body);
  });
}

/** Host daemon unavailable (not running, missing credential, or unreachable): protocol returns 503. */
export class HostDaemonUnavailable extends Error {
  constructor(cause?: unknown) {
    super("Host daemon unavailable.", { cause });
    this.name = "HostDaemonUnavailable";
  }
}

export interface HostDaemonClientOptions {
  stateDirectory: string;
  appVersion?: string;
  /** Optional local mux carrier factory for testing. */
  openProtoCarrier?: DesktopProtoCarrierFactory;
  /** Optional shared Unix daemon connection owned by Desktop main. */
  unixConnection?: DesktopUnixDaemonConnection;
  /**
   * Wait until a Host daemon is serving the state directory; requests arriving during restart queue here.
   * When unset, requests are sent immediately.
   */
  whenServing?: (signal: AbortSignal) => Promise<void>;
}

/** A forwarded request: path must be a literal `/api/...`, body is raw bytes. */
export interface HostDaemonRequest {
  method: string;
  path: string;
  contentType?: string | null;
  body?: Uint8Array;
  signal: AbortSignal;
}

/** Local Host daemon on the state directory. Control-plane RPCs travel over the Unix domain socket mux; loopback credentials are read on demand for loopback WebSocket sessions. */
export class HostDaemonClient {
  readonly #stateDirectory: string;
  readonly #whenServing: (signal: AbortSignal) => Promise<void>;
  readonly #ownsUnixConnection: boolean;
  #credential: LocalCredential | undefined;
  readonly appVersion: string;
  readonly openProtoCarrier: DesktopProtoCarrierFactory | undefined;
  readonly unixConnection: DesktopUnixDaemonConnection;

  constructor({
    stateDirectory,
    whenServing,
    appVersion = "0.0.0",
    openProtoCarrier,
    unixConnection,
  }: HostDaemonClientOptions) {
    this.#stateDirectory = stateDirectory;
    this.appVersion = appVersion;
    this.openProtoCarrier = openProtoCarrier;
    this.#whenServing = whenServing ?? (() => Promise.resolve());
    this.#ownsUnixConnection = !unixConnection;
    this.unixConnection =
      unixConnection ??
      new DesktopUnixDaemonConnection({
        stateDirectory,
        appVersion,
        ...(openProtoCarrier && {
          openCarrier: (dir, signal) => openProtoCarrier({ stateDirectory: dir }, signal),
        }),
      });
  }

  /** Close the owned Unix socket connection (no-op when externally owned). */
  close(): void {
    if (this.#ownsUnixConnection) this.unixConnection.close();
  }

  /** Negotiate `EnvironmentService/Hello` over the shared Unix socket mux. */
  protoHello(signal: AbortSignal): Promise<DesktopProtoHelloResult> {
    return this.unixConnection.hello(signal);
  }

  /** Query `EnvironmentService/Status` over the shared Unix socket mux. */
  protoStatus(signal: AbortSignal): Promise<DaemonStatusResponse> {
    return this.unixConnection.status(signal);
  }

  /** Query `EnvironmentService/Diagnostics` over the shared Unix socket mux. */
  protoDiagnostics(signal: AbortSignal): Promise<DaemonDiagnosticsResponse> {
    return this.unixConnection.diagnostics(signal);
  }

  /**
   * Open a Local owner session: one per workbench window (for an independent takeover scope), and a separate one for the main process's own reports.
   */
  session(): OwnerSession {
    return new OwnerSession(this);
  }

  /** Local credential after Host daemon becomes available; when `fresh`, drop cache and re-read (credential rotated or port changed). */
  async credential(signal: AbortSignal, fresh = false): Promise<LocalCredential> {
    const waiting = AbortSignal.any([signal, AbortSignal.timeout(SERVING_TIMEOUT_MS)]);
    try {
      await this.#whenServing(waiting);
    } catch (error: unknown) {
      if (signal.aborted) throw error;
      throw new HostDaemonUnavailable(error);
    }
    if (fresh || !this.#credential) {
      const read = readLocalCredential(this.#stateDirectory);
      // If unchanged (same Host daemon run), keep the existing object so sessions match cookies by identity instead of re-exchanging and losing takeover scopes.
      const same =
        read &&
        this.#credential?.secret === read.secret &&
        this.#credential.origin.origin === read.origin.origin;
      if (!same) this.#credential = read;
    }
    if (!this.#credential) throw new HostDaemonUnavailable();
    return this.#credential;
  }
}

/** A Local owner session: holds cookie, exchanges on demand, and forwards requests. */
export class OwnerSession {
  readonly #client: HostDaemonClient;
  /** This session's cookie and its paired credential; if the credential changes, the cookie becomes invalid. */
  #cookie: { credential: LocalCredential; value: string } | undefined;

  constructor(client: HostDaemonClient) {
    this.#client = client;
  }

  /**
   * This session's current cookie (`name=value`) and Host daemon origin: data channels are not forwarded through the main process (SIGO-289);
   * when hosted, the cookie is passed to Host daemon alongside the MessagePort, and when unhosted it is attached to the worker's loopback WebSocket handshake,
   * keeping the takeover scope consistent with this window's HTTP requests. Re-exchanges once with fresh credentials if Host daemon restarts (credential or port changed).
   */
  async owner(signal: AbortSignal): Promise<{ cookie: string; origin: URL }> {
    for (let attempt = 0; ; attempt++) {
      // A hosted MessagePort has no HTTP response to detect a stale cookie after the holder changes.
      const credential = await this.#client.credential(signal, true);
      try {
        const cookie = await this.#redeem(credential, signal);
        return { cookie, origin: credential.origin };
      } catch (error: unknown) {
        if (signal.aborted) throw error;
        if (attempt === 0) continue;
        throw error instanceof HostDaemonUnavailable ? error : new HostDaemonUnavailable(error);
      }
    }
  }

  /**
   * Dispatch a workbench request directly onto the Rust Host daemon's Unix domain socket mux
   * (`dispatchProtoOwnerRoute`).
   */
  async fetch(request: HostDaemonRequest): Promise<Response> {
    try {
      return await dispatchProtoOwnerRoute(this.#client.unixConnection, request);
    } catch (error: unknown) {
      if (request.signal.aborted || error instanceof EnvironmentUpdateRequired) throw error;
      if (error instanceof HostDaemonUnavailable) throw error;
      throw new HostDaemonUnavailable(error);
    }
  }

  /** Cookie for this session under this credential; if missing, exchange a one-time token. */
  async #redeem(credential: LocalCredential, signal: AbortSignal): Promise<string> {
    if (this.#cookie?.credential === credential) return this.#cookie.value;
    const origin = credential.origin.origin;
    const reply = await loopbackFetch(
      new URL("/api/local/session", origin),
      {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: new TextEncoder().encode(JSON.stringify({ token: issueLocalOwnerToken(credential) })),
        signal,
      },
      false,
    );
    await reply.body?.cancel();
    const value = reply.status === 200 ? reply.headers.getSetCookie()[0]?.split(";")[0] : undefined;
    // Exchange failed: credential file is left over from a previous Host daemon run, or Host daemon is exiting.
    if (!value) throw new HostDaemonUnavailable(new Error(`local session ${reply.status}`));
    this.#cookie = { credential, value };
    return value;
  }
}

/**
 * Check whether a Host daemon is already serving the state directory (typically CLI-launched sigo): read its status over loopback as Local owner
 * using the credential in the state directory and return the single-instance lock holder. Missing credential, connect failure, exchange failure,
 * or invalid response are treated as none (returns undefined). Desktop checks once on startup and attaches as a client rather than spawning a utility process to race for the lock.
 */
export async function findServingHostDaemon(
  stateDirectory: string,
  signal: AbortSignal,
  appVersion?: string,
  openCarrier?: (
    dir: string,
    signal: AbortSignal,
  ) => Promise<import("@sigo/secure-channel").Carrier> | import("@sigo/secure-channel").Carrier,
): Promise<HostDaemonHolder | undefined> {
  const connection = new DesktopUnixDaemonConnection({
    stateDirectory,
    ...(appVersion && { appVersion }),
    ...(openCarrier && { openCarrier }),
  });
  try {
    return await connection.holder(signal);
  } catch {
    // No Rust Host daemon serving on the Unix socket yet.
    return undefined;
  } finally {
    connection.close();
  }
}
