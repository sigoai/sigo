import { Agent, request as httpRequest } from "node:http";
import { hostname } from "node:os";
import { Readable } from "node:stream";

import {
  issueLocalOwnerToken,
  readLocalCredential,
  type LocalCredential,
} from "@sigo/access/server";
import {
  ENVIRONMENT_HELLO_PATH,
  HOST_DAEMON_STATUS_PATH,
  LOCAL_ENVIRONMENT_PATH,
  hostDaemonStatusSchema,
  type HostDaemonHolder,
} from "@sigo/environment/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import { LOCAL_CHANNEL_PATH } from "@sigo/relay/contract";
import { z } from "zod";

import {
  daemonProtocol,
  type DaemonProtocol,
  type DesktopProtoCarrierFactory,
  type DesktopProtoHelloResult,
} from "./daemon-protocol.ts";
import {
  DesktopUnixDaemonConnection,
  type DaemonDiagnosticsResponse,
  type DaemonStatusResponse,
} from "./unix-daemon-connection.ts";

// Desktop main process acting as a local Host daemon client (ADR-0014): reads the local credential in the state directory to sign a one-time token,
// exchanges it at `POST /api/local/session` for a Local owner cookie, and forwards requests over loopback. The cookie stays in the main process
// and is never given to the renderer. Independent of Electron: workbench API contract tests use this same class to drive the desktop protocol transport.
//
// Loopback forwarding was chosen after SIGO-162 benchmarks (ADR-0014 "How desktop protocols are forwarded"): ~0.1 ms slower per call than MessagePort,
// but reuses Host daemon's single HTTP handler, backpressure, and cancel-on-disconnect, and works identically against a CLI-launched Host daemon.

/** Max wait for Host daemon availability before replying unavailable. */
const SERVING_TIMEOUT_MS = 15_000;

/** Error code in refusal responses (Host daemon JSON `{ error }`). */
const refusalSchema = z.object({ error: z.string() });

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
    outgoing.once("error", (error) =>
      // Reused idle keep-alive socket was closed by peer (Host daemon just exited): request never arrived, mark it for caller retry.
      reject(
        outgoing.reusedSocket && isCode(error, "ECONNRESET") ? new StaleConnection(error) : error,
      ),
    );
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
  /** Build-time daemon protocol mode (defaults to `"orpc"`). */
  protocol?: DaemonProtocol;
  /** Optional local mux carrier factory used when `protocol === "proto"`. */
  openProtoCarrier?: DesktopProtoCarrierFactory;
  /** Optional shared Unix daemon connection owned by Desktop main when `protocol === "proto"`. */
  unixConnection?: DesktopUnixDaemonConnection;
  /**
   * Wait until a Host daemon is serving the state directory (`HostDaemonManager.whenServing` in desktop); requests arriving during restart queue here.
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

function isCode(error: unknown, code: string) {
  return error instanceof Error && "code" in error && error.code === code;
}

/** Reused idle keep-alive connection was closed before sending: request never reached Host daemon. */
class StaleConnection extends Error {
  constructor(cause: unknown) {
    super("Stale loopback connection.", { cause });
    this.name = "StaleConnection";
  }
}

/**
 * Request was not delivered (Host daemon just exited, port changed, or reused idle connection broke): retrying once with fresh credentials is safe.
 * Other connection errors (where the request may have been processed) are not retried.
 */
function undelivered(error: unknown) {
  return error instanceof StaleConnection || isCode(error, "ECONNREFUSED");
}

/** Local Host daemon on the state directory. Credentials are read and cached on demand and automatically refreshed when Host daemon restarts (credential rotation or port change). */
export class HostDaemonClient {
  readonly #stateDirectory: string;
  readonly #whenServing: (signal: AbortSignal) => Promise<void>;
  readonly #ownsUnixConnection: boolean;
  #credential: LocalCredential | undefined;
  readonly appVersion: string;
  readonly protocol: DaemonProtocol;
  readonly openProtoCarrier: DesktopProtoCarrierFactory | undefined;
  readonly unixConnection: DesktopUnixDaemonConnection | undefined;

  constructor({
    stateDirectory,
    whenServing,
    appVersion = "0.0.0",
    protocol = daemonProtocol(),
    openProtoCarrier,
    unixConnection,
  }: HostDaemonClientOptions) {
    this.#stateDirectory = stateDirectory;
    this.appVersion = appVersion;
    this.protocol = protocol;
    this.openProtoCarrier = openProtoCarrier;
    this.#whenServing = whenServing ?? (() => Promise.resolve());
    if (protocol === "proto") {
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
    } else {
      this.#ownsUnixConnection = false;
      this.unixConnection = undefined;
    }
  }

  /** Close the owned Unix socket connection (no-op in `"orpc"` mode or when externally owned). */
  close(): void {
    if (this.#ownsUnixConnection) this.unixConnection?.close();
  }

  /** Negotiate `EnvironmentService/Hello` over the shared Unix socket mux (`"proto"` mode only). */
  protoHello(signal: AbortSignal): Promise<DesktopProtoHelloResult> {
    if (!this.unixConnection) {
      throw new HostDaemonUnavailable(
        new Error("Proto Unix connection is only enabled in proto mode."),
      );
    }
    return this.unixConnection.hello(signal);
  }

  /** Query `EnvironmentService/Status` over the shared Unix socket mux (`"proto"` mode only). */
  protoStatus(signal: AbortSignal): Promise<DaemonStatusResponse> {
    if (!this.unixConnection) {
      throw new HostDaemonUnavailable(
        new Error("Proto Unix connection is only enabled in proto mode."),
      );
    }
    return this.unixConnection.status(signal);
  }

  /** Query `EnvironmentService/Diagnostics` over the shared Unix socket mux (`"proto"` mode only). */
  protoDiagnostics(signal: AbortSignal): Promise<DaemonDiagnosticsResponse> {
    if (!this.unixConnection) {
      throw new HostDaemonUnavailable(
        new Error("Proto Unix connection is only enabled in proto mode."),
      );
    }
    return this.unixConnection.diagnostics(signal);
  }

  /**
   * Open a Local owner session: one per workbench window (for an independent takeover scope), and a separate one for the main process's own reports.
   * Sessions live in Host daemon memory and expire on restart, re-exchanging on the next request.
   */
  session(): OwnerSession {
    return new OwnerSession(this);
  }

  /** Read local credential without throwing when loopback credentials are not written (e.g. proto-only Rust daemon). */
  tryLocalCredential(): LocalCredential | undefined {
    return readLocalCredential(this.#stateDirectory);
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
   * Forward a workbench request to Host daemon and return its response (including streams) verbatim; aborting `signal` or canceling the response stream
   * closes the loopback socket so Host daemon releases terminal streams. After a Host daemon restart, on a stale cookie or confirmed undelivered request,
   * re-read credentials and retry once on a fresh connection to avoid picking an uncleaned stale socket from the pool.
   */
  async fetch(request: HostDaemonRequest): Promise<Response> {
    if (this.#client.protocol === "proto") {
      const protoReply = await this.#tryProtoFetch(request);
      if (protoReply) return protoReply;
    }
    let fresh = false;
    for (let attempt = 0; ; attempt++) {
      const credential = await this.#client.credential(request.signal, fresh);
      let response: Response;
      try {
        response = await this.#send(credential, request, fresh ? false : loopbackAgent);
      } catch (error: unknown) {
        if (request.signal.aborted) throw error;
        if (attempt === 0 && undelivered(error)) {
          fresh = true;
          continue;
        }
        if (error instanceof EnvironmentUpdateRequired) throw error;
        throw new HostDaemonUnavailable(error);
      }
      if (attempt > 0 || response.status !== 403) return response;
      const refusal = refusalSchema.safeParse(
        await response
          .clone()
          .json()
          .catch(() => undefined),
      );
      if (!refusal.success || refusal.data.error !== "local_owner_required") return response;
      await response.body?.cancel();
      this.#cookie = undefined;
      fresh = true;
    }
  }

  async #tryProtoFetch(request: HostDaemonRequest): Promise<Response | undefined> {
    const unix = this.#client.unixConnection;
    if (!unix) return undefined;
    const pathname = request.path.split("?", 1)[0] ?? request.path;
    try {
      if (pathname === ENVIRONMENT_HELLO_PATH) {
        const result = await unix.hello(request.signal);
        return Response.json(result.reply, { status: 200 });
      }
      if (pathname === HOST_DAEMON_STATUS_PATH) {
        const status = await unix.status(request.signal);
        const daemon = status.daemon;
        if (!daemon) throw new HostDaemonUnavailable(new Error("Missing daemon descriptor."));
        return Response.json(
          { host: daemon.host, pid: daemon.pid, startedAt: daemon.startedAtMs },
          { status: 200 },
        );
      }
      if (pathname === LOCAL_ENVIRONMENT_PATH) {
        const status = await unix.status(request.signal);
        const id = status.daemon?.environmentId;
        if (!id) throw new HostDaemonUnavailable(new Error("Missing daemon environmentId."));
        return Response.json({ id, name: hostname() }, { status: 200 });
      }
      // Ensure Unix socket hello succeeded (and surface update_client/update_daemon as 426) before
      // checking for any legacy loopback route.
      await unix.hello(request.signal);
      if (!this.#client.tryLocalCredential()) {
        return Response.json({ error: "not_found" }, { status: 404 });
      }
      return undefined;
    } catch (error: unknown) {
      if (request.signal.aborted || error instanceof EnvironmentUpdateRequired) throw error;
      if (error instanceof HostDaemonUnavailable) throw error;
      throw new HostDaemonUnavailable(error);
    }
  }

  async #send(
    credential: LocalCredential,
    request: HostDaemonRequest,
    agent: Agent | false,
  ): Promise<Response> {
    const cookie = await this.#redeem(credential, request.signal);
    const origin = credential.origin.origin;
    const headers: Record<string, string> = { Origin: origin, Cookie: cookie };
    if (request.contentType) headers["Content-Type"] = request.contentType;
    return loopbackFetch(
      new URL(request.path, origin),
      {
        method: request.method,
        headers,
        ...(request.body && { body: request.body }),
        signal: request.signal,
      },
      agent,
    );
  }

  /** Verify channel support for a separately installed Host daemon using its Local owner credentials. */
  async hasSecureChannel(
    owner: { origin: URL; cookie: string },
    signal: AbortSignal,
  ): Promise<boolean> {
    const response = await loopbackFetch(
      new URL(LOCAL_CHANNEL_PATH, owner.origin),
      { method: "POST", headers: { Origin: owner.origin.origin, Cookie: owner.cookie }, signal },
      false,
    );
    await response.body?.cancel();
    if (response.status === 204) return true;
    if (response.status === 404) return false;
    throw new HostDaemonUnavailable(new Error(`local channel ${response.status}`));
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
  protocol: DaemonProtocol = daemonProtocol(),
): Promise<HostDaemonHolder | undefined> {
  if (protocol === "proto") {
    const connection = new DesktopUnixDaemonConnection({
      stateDirectory,
      ...(appVersion && { appVersion }),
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
  const session = new HostDaemonClient({
    stateDirectory,
    protocol,
    ...(appVersion && { appVersion }),
  }).session();
  try {
    const response = await session.fetch({
      method: "POST",
      path: HOST_DAEMON_STATUS_PATH,
      contentType: "application/json",
      body: new TextEncoder().encode("{}"),
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const status = hostDaemonStatusSchema.safeParse(await response.json());
    return status.success ? status.data : undefined;
  } catch {
    // No Host daemon serving (or stale credential from a previous run): caller will host its own.
    return undefined;
  }
}
