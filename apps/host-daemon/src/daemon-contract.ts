import type { Server, ServerResponse } from "node:http";

import type { HostDaemonHolder, HostDaemonLauncher } from "@sigo/environment/contract";
import type { CoreReport } from "@sigo/environment/server";
import type { ListedModelProviderId } from "@sigo/model-access/contract";
import type { HostLookupFn, LoginShellPort, QuotaTimerScheduler } from "@sigo/model-access/server";
import type { CliSubprocessPort, CliTurnDeadlines } from "@sigo/pi-brain-adapter";
import type { Carrier } from "@sigo/secure-channel";
import type { openNodeSqliteStore } from "@sigo/sqlite-store";

import type { CloudHeartbeatReportResult } from "./cloud-reporter.ts";
import type { FilesChannelsTestOverrides } from "./files-channel.ts";
import type { HostDaemonRoutinesTestOptions } from "./routines-runtime.ts";
import type { RuntimeSupervisorOptions } from "./runtime-supervisor.ts";
import type { StreamChannelRegistration } from "./stream-socket.ts";
import type { OpenChannel, RecordTransport } from "./terminal-data-channel.ts";

export interface HostDaemonOptions {
  /** Use the packaged executable for the independently supervised on-demand Runtime worker. */
  workers?: RuntimeSupervisorOptions;
  /** Optional in-process Workspace replica starter; startup failure degrades Workspace sync without stopping the Host daemon (ADR-0068). */
  startReplica?: (stateDirectory: string) => Promise<{ stop(): Promise<void> } | undefined>;
  /** Host kind, recorded in the single-instance lock for `sigo status` and later callers to display; Host daemon does not alter behavior based on it. */
  host: HostDaemonLauncher;
  appVersion?: string;
  /** Remote writes require an explicit setting in the daemon process. */
  allowRemoteWrites?: boolean;
  /** Host-specific signed updater, available only with packaged release trust. */
  updateRuntime?: () => Promise<unknown>;
  /**
   * Build the Bot runtime (Bots, Pi engine, Skills sync, CLI agent detection, Live Preview listener) on first use instead of
   * during startup (ADR-0049 decision 8). Defaults to on for a Desktop-hosted Host daemon.
   */
  lazyBotRuntime?: boolean;
  stateDirectory: string;
  /**
   * Runs the Chat bridge entry (`sigo chat`, ADR-0012); Host daemon appends the agent and the folder bridges listen in.
   * Omitted, the create menu launches Antigravity plain, without Chat.
   */
  chatBridgeCommand?: readonly string[];
  /**
   * Fixed core socket list (for CLI `SIGO_CORE_SOCKETS` multi-core mode). When unset, resolves before each
   * connection in order: HC_SOCKET -> saved selection in state directory -> local scan, matching the desktop workbench.
   */
  coreSockets?: readonly string[];
  /** Local loopback listening port (Local workbench page, APIs, and Relay tunnel); 0 lets the OS assign one. Binds to 127.0.0.1 only. */
  port: number;
  /** Foreground diagnostics, including listener readiness and local device notices. */
  log?: (message: string) => void;
  /** Open the shared Bot store with the SQLite driver selected by the host runtime. */
  openBotStore?: typeof openNodeSqliteStore;
  /** Web build assets directory; defaults to the `@sigo/web/assets` package directory. */
  webAssets?: string;
  /**
   * Extra allowed local page origins (must be `http://127.0.0.1:<port>` or `http://localhost:<port>`):
   * when the dev server proxies `/api`, the request Origin is the dev server address (SIGO-161).
   */
  pageOrigins?: readonly string[];
  /**
   * Reused local credential secret (43 base64url chars). When unset, generated fresh on each start; the dev entrypoint
   * (SIGO-161) passes the same secret across Host daemon restarts so Local owner cookies in open pages remain valid.
   */
  localSecret?: string;
  /**
   * Explicit Service (API) origin for HTTP calls and discovery; when unset, uses the Service linked via `sigo login` or
   * desktop sign-in. The Relay origin is always read from that Service's discovery document (ADR-0040).
   */
  serviceOrigin?: URL;
  /**
   * Direct Expo Push configuration (local fixture or custom Expo access token). Setting either sends directly to Expo;
   * otherwise uses the Service's push gateway when linked, or falls back directly to https://exp.host when no gateway or no account link exists.
   */
  pushOrigin?: string;
  pushAccessToken?: string;
  /** Snooze duration (default 1 hour); shortened during acceptance to observe scheduled re-pushes. */
  inboxSnoozeMs?: number;
  /** Bot turn deadlines for coding plan subprocesses (defaults cover cold start and long tool calls); tests shorten them. */
  botTurnDeadlines?: Partial<CliTurnDeadlines>;
  /** Optional `@sigo/model-access` & CLI brain provider overrides for integration tests. */
  modelAccess?: {
    /** Login shell host runtime discovery runs in; production uses this computer's, tests inject a fake. */
    readonly loginShell?: LoginShellPort | undefined;
    /** Coding plan subprocess port; production uses the Node implementation, tests inject a fake here. */
    readonly cliSubprocess?: CliSubprocessPort | undefined;
    readonly fetchFn?: typeof globalThis.fetch | undefined;
    readonly providerBaseUrls?: Partial<Record<ListedModelProviderId, string>> | undefined;
    readonly lookupHost?: HostLookupFn | undefined;
    readonly allowLoopbackForTests?: boolean | undefined;
    readonly masterKey?: Uint8Array | undefined;
    readonly timerScheduler?: QuotaTimerScheduler | undefined;
    readonly now?: (() => number) | undefined;
  };
  /** Optional `@sigo/routines` overrides for integration tests (clock, repo probes, push spy). */
  routines?: HostDaemonRoutinesTestOptions | undefined;
  /** Optional zero-wake encrypted snapshot publisher overrides (pagination window sizes for tests). */
  snapshots?: {
    readonly hotWindowSize?: number | undefined;
    readonly archivePageSize?: number | undefined;
    readonly debounceMs?: number | undefined;
    readonly fetchFn?: typeof globalThis.fetch | undefined;
  };
  /** Optional additional streaming channels registered alongside the terminal data channel (e.g. Files channel or test channels). */
  extraStreamChannels?: readonly StreamChannelRegistration[] | undefined;
  /** Optional Files channel overrides for integration/protocol tests (git runner, debounce/rate limits). */
  files?: FilesChannelsTestOverrides | undefined;
  /** Optional CloudEnvironmentDO lifecycle reporter config (auto-enabled when `SIGO_CLOUD_ENVIRONMENT=1`). */
  cloudReporter?: {
    readonly enabled?: boolean | undefined;
    readonly intervalMs?: number | undefined;
    readonly fetchFn?: typeof globalThis.fetch | undefined;
    readonly now?: (() => number) | undefined;
    readonly onQuotaExhausted?: (() => Promise<void> | void) | undefined;
  };
}

export interface HostDaemon {
  /** Actual listening port. */
  port: number;
  /** Isolated loopback origin serving authenticated Live Previews (`http://127.0.0.1:<ephemeralPort>`); unset until first use. */
  livePreviewOrigin(): string | undefined;
  /** Local workbench URL with a freshly signed single-use token (same as printed by `sigo daemon run` and used by `sigo open`). */
  localWorkbenchUrl(): URL;
  /** Which core source is active and whether it is reachable; reports unreachable without falling back to scan if a saved core is missing. */
  core(signal?: AbortSignal): Promise<CoreReport>;
  /** Environment ID of this computer. */
  environmentId: string;
  /** Earliest scheduled wake timestamp across Pi engine, Routines, and quota windows (for `CloudEnvironmentDO` alarms). */
  getNextScheduledWakeAt(): number | null;
  /** Trigger an immediate signed `/heartbeat` report to `CloudEnvironmentDO` when cloud reporting is enabled. */
  reportCloudHeartbeatNow(runtimeSecondsDelta?: number): Promise<CloudHeartbeatReportResult>;
  /** Trigger an immediate signed `/hibernate` report with `nextWakeAt` to `CloudEnvironmentDO` when cloud reporting is enabled. */
  reportCloudHibernateNow(): Promise<boolean>;
  /** Immediately encrypt and publish Bot presence + read snapshots (and R2 archive pages) to Relay. */
  publishBotSnapshotsNow(): Promise<{
    readonly published: boolean;
    readonly presenceSeq: number | null;
    readonly botsPublished: number;
  }>;
  /**
   * Open a Terminal data channel as Local owner over an in-process transport (SIGO-289: MessagePort direct to the client data-channel worker in desktop host).
   * `cookie` is the Local owner session cookie (`name=value`, matching HTTP calls over loopback from this window for consistent control scope);
   * returns undefined if not a valid Local owner session or shutting down, and the caller closes the transport.
   */
  acceptChannel(carrier: Carrier, signal: AbortSignal): Promise<void>;
  openLocalChannel(cookie: string | undefined, carrier: Carrier): Promise<void>;
  openLocalRecords(cookie: string, transport: RecordTransport): OpenChannel | undefined;
  /**
   * Open a Files channel as Local owner over an in-process transport (ADR-0038, SIGO-420: MessagePort direct to the client in desktop host).
   * Returns undefined if not a valid Local owner session or shutting down.
   */
  openLocalFiles(cookie: string, transport: RecordTransport): OpenChannel | undefined;
  /**
   * Open a Chat channel as Local owner over an in-process transport (ADR-0012, SIGO-490: MessagePort direct to the client in desktop host).
   * Returns undefined if not a valid Local owner session or shutting down.
   */
  openLocalConversations(cookie: string, transport: RecordTransport): OpenChannel | undefined;
  /** Stop listeners and Relay connection, abort in-flight core requests, and close local storage once active API calls finish. */
  stop(options?: { readonly drainMs?: number | undefined }): Promise<void>;
}

/**
 * Start result. Only one Host daemon may run per state directory at a time: returns `already_running` with the
 * existing live holder if active, or takes over a stale lock if the previous holder process is gone.
 */
export type HostDaemonStart =
  | { kind: "started"; hostDaemon: HostDaemon }
  | { kind: "already_running"; holder: HostDaemonHolder };

/** Rejection reply (JSON error code) for the local listener entrypoint. */
export function refuse(response: ServerResponse, status: number, error: string): void {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify({ error }));
}

/** Bind a listener to 127.0.0.1 and resolve the actual port. */
export function listenLoopback(listener: Server, requestedPort: number): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(requestedPort, "127.0.0.1", () => {
      listener.off("error", reject);
      const address = listener.address();
      if (!address || typeof address === "string") reject(new Error("Missing TCP listener."));
      else resolve(address.port);
    });
  });
}

// Report background failures while keeping the Host daemon process alive (SIGO-381).
export function backgroundFailed(loop: string, error: unknown): void {
  console.error(`${loop} failed:`, error);
}
