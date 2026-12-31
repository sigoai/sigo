// Seam 1 fixture: runs the official deployment (ADR-0040) in one Miniflare: the built API Worker (apps/server/dist) and
// the built Relay Worker (apps/relay/dist), bound to the same fresh D1 database with committed migrations applied.
// Config is loaded from each wrangler.jsonc so tests and production share compatibility settings and bindings.
// Outbound requests (GitHub OAuth, etc.) go through the outbound fake so tests have no network dependency.
import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Miniflare, type MiniflareOptions, type WorkerOptions } from "miniflare";
import { unstable_getMiniflareWorkerOptions } from "wrangler";
import { z } from "zod";

import { applyPendingMigrations, copyMigratedDatabase, DATABASE_ID } from "./d1.ts";
import { bindGrantFixtures, grantFixtureWorker } from "./grant-fixtures.ts";

const STARTUP_TIMEOUT_MS = 20_000;
const SERVER = "sigo-server";
const RELAY = "sigo-relay";
const RELAY_CONTROL_OUTAGE = "sigo-relay-control-outage";

/** Injects a fault in a RelayControl link update while forwarding the other operations. */
const relayControlOutage = {
  name: RELAY_CONTROL_OUTAGE,
  compatibilityDate: "2026-02-01",
  modules: true,
  script: `
    import { WorkerEntrypoint } from "cloudflare:workers";
    export default class RelayControlOutage extends WorkerEntrypoint {
      environmentStatuses(ids) { return this.env.RELAY.environmentStatuses(ids); }
      publishLink(...args) {
        if (this.env.PUBLICATION_UNAVAILABLE) throw new Error("Simulated Relay link publication outage");
        return this.env.RELAY.publishLink(...args);
      }
      enqueueWebhook(...args) { return this.env.RELAY.enqueueWebhook(...args); }
      listPendingWebhooks(...args) { return this.env.RELAY.listPendingWebhooks(...args); }
      ackWebhook(...args) { return this.env.RELAY.ackWebhook(...args); }
      queuedWebhookCount(...args) { return this.env.RELAY.queuedWebhookCount(...args); }
      isSuperseded(...args) { return this.env.RELAY.isSuperseded(...args); }
      fenceLink(...args) { return this.env.RELAY.fenceLink(...args); }
      disconnectLink(...args) {
        if (this.env.CLEANUP_UNAVAILABLE) throw new Error("Simulated Relay link cleanup outage");
        return this.env.RELAY.disconnectLink(...args);
      }
    }
  `,
  serviceBindings: { RELAY: { name: RELAY, entrypoint: "RelayControl" } },
} satisfies WorkerOptions;

/** better-auth secret for the test service; test-only, used to encrypt signing keys in storage. */
export const TEST_AUTH_SECRET = "sigo-test-secret-0123456789abcdef";

/** Billing/admin secret for tests that explicitly exercise `PUT /v1/cloud/plan`. */
export const TEST_CLOUD_ADMIN_SECRET = "sigo-test-cloud-admin-secret-0123456789";

/** Faults a test can switch on to simulate a partial outage between the two Workers. */
export interface ServiceFaults {
  /** `RelayControl.disconnectLink` throws while status and mailbox calls keep working. */
  relayCleanupUnavailable?: boolean;
  relayPublicationUnavailable?: boolean;
  /** The API Worker loses its R2 binding. */
  cloudStorageUnavailable?: boolean;
  explainerContentUnavailable?: boolean;
  explainerPublicContentUnavailable?: boolean;
}

export interface ServiceOptions extends ServiceFaults {
  workspaceBackups?: boolean;
  /** Run the built combined Service and Relay Worker used by self-hosted deployments. */
  selfHosted?: boolean;
  /** Public API origin; Seam 1 uses a synthetic https origin, while browser tests pass the real listen address. */
  origin?: string;
  /** Public Relay origin advertised in discovery; defaults to a synthetic origin, or the Relay listen address with `relayPort`. */
  relayOrigin?: string;
  /** Pass `null` to run a self-hosted Service without a configured `SIGO_WEB_ORIGIN`. */
  webOrigin?: string | null;
  /** Fixed API listen port (needed for browser tests); omit to use dispatchFetch only. */
  port?: number;
  /** Fixed Relay listen port; browser tests pass it together with `port`. */
  relayPort?: number;
  /** Drop the first paused roster push after the grant journal commits. */
  interruptPausedRoster?: boolean;
  /** Reject standby registration while serving the ordinary Relay WebSocket endpoints. */
  rejectStandbyRegistration?: boolean;
  restoreRetiredHost?: boolean;
  /** Close a prepared candidate's socket when it asks the Relay to commit. */
  rejectStandbyCommit?: boolean;
  /** Intercept all Worker outbound requests, such as GitHub token and user endpoints. */
  outbound?: (request: Request) => Response | Promise<Response>;
  /** Add or override API Worker bindings, e.g. to omit credentials for a sign-in provider. */
  bindings?: Record<string, string>;
  /** Read the API and Relay bundles from `<bundleRoot>/<app>/index.js` instead of each app's `dist`. */
  bundleRoot?: string;
  /** Persist D1, R2, and DO state here; required to support `restart()` with data preserved. */
  persistRoot?: string;
  /**
   * `deny` runs `test/workers/workspace-entitlement-denied.ts` (refuses every write);
   * `plan` runs `test/workers/plan-entitlement.ts` (Free/Pro/Max quota rules + recording email sender).
   */
  workspaceEntitlement?: "deny" | "plan";
  /** `recording` runs the test-only API build (`test/workers/recording-email.ts`) whose emails `sentEmails()` reads. */
  email?: "recording";
  /** Runs `test/workers/collab-host.ts` (real CollabRoom + WorkspaceStore with fast revision idle alarm and test Task body host). */
  collabHost?: boolean;
  /** Runs `test/workers/bulk-tasks-host.ts` (real WorkspaceStore + CollabRoom with fast `/__test/seed-tasks` seeder for 10k-task perf tests). */
  bulkTasksHost?: boolean;
}

export interface ServiceRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Client IP, sent in cf-connecting-ip as at Cloudflare's edge. */
  ip?: string;
}

export interface TestService {
  /** API origin: the Service identity clients store. */
  origin: URL;
  /** Relay origin: WebSockets and Live Preview. */
  relayOrigin: URL;
  webOrigin: string;
  /** Send a request to the API Worker with the specified client IP (cf-connecting-ip) without following redirects. */
  fetch(path: string, init?: ServiceRequest): Promise<Response>;
  /** Raw Miniflare dispatch to the API origin, keeping `webSocket` on upgrade responses. */
  dispatchApi(
    path: string,
    init?: Parameters<Miniflare["dispatchFetch"]>[1],
  ): ReturnType<Miniflare["dispatchFetch"]>;
  /** Send a request to the Relay Worker without following redirects. */
  relayFetch(path: string, init?: ServiceRequest): Promise<Response>;
  /** Raw Miniflare dispatch to the Relay origin, keeping `webSocket` on upgrade responses. */
  dispatchRelay(
    path: string,
    init?: Parameters<Miniflare["dispatchFetch"]>[1],
  ): ReturnType<Miniflare["dispatchFetch"]>;
  restoreRetiredHost(environmentId: string, generation: string): Promise<void>;
  d1(): ReturnType<Miniflare["getD1Database"]>;
  r2(): ReturnType<Miniflare["getR2Bucket"]>;
  readonly miniflare: Miniflare;
  /**
   * Simulate a restart of both Workers: stop workerd and restart on the same ports and persisted data, dropping all WebSockets.
   * `whileDown` runs while stopped to assert behavior when the Service is offline.
   */
  restart(whileDown?: () => Promise<void>): Promise<void>;
  /** Switch outage faults on or off. Persisted services cold-start the replacement after the old one stops. */
  reconfigure(faults: ServiceFaults): Promise<void>;
  /** Emails the recording build sent so far, oldest first; needs `email: "recording"` or `workspaceEntitlement: "plan"`. */
  sentEmails(): Promise<RecordedEmail[]>;
  /** Switches the recording email sender delivery outcome; needs `email: "recording"`. */
  setEmailDelivery(mode: "sent" | "failed" | "rate_limited"): Promise<void>;
  /**
   * Brings the unsent alerts of a Workspace `ms` nearer and returns how many moved; needs `email: "recording"`. Poll it
   * after a failed send, whose retry is not scheduled until the send ends.
   */
  elapse(workspaceId: string, ms: number): Promise<number>;
  /** Sets an account's plan tier (or the default tier when `accountId` is omitted); needs `workspaceEntitlement: "plan"`. */
  setAccountPlan(plan: "free" | "pro" | "max", accountId?: string): Promise<void>;
  dispose(): Promise<void>;
}

/** Default OAuth app credentials; values are arbitrary, only required to be non-empty. */
export const TEST_PROVIDER_BINDINGS: Record<string, string> = {
  GITHUB_CLIENT_ID: "test-github-client",
  GITHUB_CLIENT_SECRET: "test-github-secret",
  GOOGLE_CLIENT_ID: "test-google-client",
  GOOGLE_CLIENT_SECRET: "test-google-secret",
};

function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = addAbortListener(signal, () => reject(signal.reason));
    void pending.then(resolve, reject).finally(() => abort[Symbol.dispose]());
  });
}

export async function waitForWorkerOrigin(worker: Miniflare, signal: AbortSignal) {
  return (await untilAborted(worker.ready, signal)).origin;
}

/**
 * Miniflare options for a built Worker: bindings and compatibility settings come from its wrangler.jsonc, script comes from dist.
 * List a single-file module explicitly to avoid Miniflare statically scanning dynamic variable imports inside better-auth
 * (only executed on the node:sqlite branch; Workers deployment is unaffected).
 */
function builtWorkerOptions(
  app: "server" | "relay" | "explainer-public" | "self-host",
  name: string,
  bundle = "index.js",
  bundleRoot?: string,
) {
  const config = fileURLToPath(new URL(`../../${app}/wrangler.jsonc`, import.meta.url).href);
  const script = bundleRoot
    ? join(bundleRoot, app, bundle)
    : fileURLToPath(new URL(`../../${app}/dist/${bundle}`, import.meta.url).href);
  const { workerOptions } = unstable_getMiniflareWorkerOptions(config);
  return {
    ...workerOptions,
    name,
    // Keep module paths inside each Worker root when Vitest runs from apps/server.
    modulesRoot: dirname(script),
    modules: [{ type: "ESModule" as const, path: script, contents: readFileSync(script) }],
  };
}

/** Mirrors the routes in `test/workers/recording-email.ts` and `test/workers/plan-entitlement.ts`. */
const SENT_EMAILS_PATH = "/__test/sent-emails";
const EMAIL_MODE_PATH = "/__test/email-mode";
const SET_PLAN_PATH = "/__test/plan";

const recordedEmailsSchema = z.array(
  z.object({
    to: z.string(),
    subject: z.string(),
    html: z.string(),
    text: z.string(),
    initiator: z.string().optional(),
    links: z.array(z.string()),
  }),
);

export type RecordedEmail = z.infer<typeof recordedEmailsSchema>[number];

function serverBundle(options: ServiceOptions) {
  if (options.bulkTasksHost) return "test-bulk-tasks/bulk-tasks-host.js";
  if (options.collabHost) return "test-collab/collab-host.js";
  if (options.workspaceEntitlement === "deny" && options.email === "recording")
    throw new Error("Pick one test-only API build: workspaceEntitlement or email.");
  if (options.workspaceEntitlement === "deny") return "test/workspace-entitlement-denied.js";
  if (options.workspaceEntitlement === "plan") return "test-plan/plan-entitlement.js";
  if (options.email === "recording") return "test-email/recording-email.js";
  return undefined;
}

function relayListenOrigin(options: ServiceOptions) {
  if (options.relayOrigin) return new URL(options.relayOrigin);
  if (options.relayPort !== undefined) return new URL(`http://127.0.0.1:${options.relayPort}`);
  return new URL("https://relay.service.test");
}

export async function startService(options: ServiceOptions = {}): Promise<TestService> {
  const origin = new URL(options.origin ?? "https://service.test");
  const relayOrigin = options.selfHosted ? origin : relayListenOrigin(options);
  if (
    !options.selfHosted &&
    relayOrigin.hostname === origin.hostname &&
    options.relayPort === undefined
  )
    throw new Error("Without relayPort the Relay origin needs its own hostname for routing.");
  const webOrigin = options.webOrigin === null ? "" : (options.webOrigin ?? "https://web.test");
  const d1Databases = { DB: DATABASE_ID };
  const temporaryRoot = options.persistRoot
    ? undefined
    : mkdtempSync(join(tmpdir(), "sigo-test-service-"));
  const d1Persist = join(options.persistRoot ?? temporaryRoot ?? "", "d1");
  const r2Buckets = {
    CLOUD_STORAGE: options.persistRoot ? "sigo-cloud" : randomUUID(),
    EXPLAINER_CONTENT: options.persistRoot ? "sigo-explainers" : randomUUID(),
    EXPLAINER_PUBLIC_CONTENT: options.persistRoot ? "sigo-explainers-public" : randomUUID(),
  };
  const archiveBucket = options.persistRoot ? "sigo-workspace-files" : randomUUID();
  const outbound = options.outbound;
  const outboundOptions = outbound && { outboundService: (request: Request) => outbound(request) };
  const sharedOptions = {
    ...(options.port !== undefined && { host: "127.0.0.1", port: options.port }),
    d1Persist,
    ...(options.persistRoot && {
      r2Persist: `${options.persistRoot}/r2`,
      durableObjectsPersist: `${options.persistRoot}/do`,
    }),
  };
  function config(faults: ServiceFaults): MiniflareOptions {
    const relayFault = faults.relayCleanupUnavailable || faults.relayPublicationUnavailable;
    const serverBundleOptions = builtWorkerOptions(
      "server",
      SERVER,
      serverBundle(options),
      options.bundleRoot,
    );
    const server = {
      ...serverBundleOptions,
      ...(options.interruptPausedRoster && {
        modules: [
          {
            type: "ESModule" as const,
            path: join(serverBundleOptions.modulesRoot, "roster-fault.js"),
            contents: `
              export * from "./index.js";
              export { default } from "./index.js";
              import { WorkspaceStore as Store } from "./index.js";
              export class WorkspaceStore extends Store {
                pushRoster(snapshot) {
                  if (!this.ctx.storage.kv.get("interrupted") && snapshot.paused?.length) {
                    this.ctx.storage.kv.put("interrupted", true);
                    throw new Error("Simulated roster outage");
                  }
                  return super.pushRoster(snapshot);
                }
              }
            `,
          },
          ...serverBundleOptions.modules,
        ],
      }),
      d1Databases,
      r2Buckets: {
        ...(!faults.explainerPublicContentUnavailable && {
          EXPLAINER_PUBLIC_CONTENT: r2Buckets.EXPLAINER_PUBLIC_CONTENT,
        }),
        ...(!faults.cloudStorageUnavailable && { CLOUD_STORAGE: r2Buckets.CLOUD_STORAGE }),
        ...(!faults.explainerContentUnavailable && {
          EXPLAINER_CONTENT: r2Buckets.EXPLAINER_CONTENT,
        }),
      },
      bindings: {
        SIGO_SERVICE_ORIGIN: origin.origin,
        ...(webOrigin !== "" && { SIGO_WEB_ORIGIN: webOrigin }),
        SIGO_RELAY_ORIGIN: relayOrigin.origin,
        ...(!options.selfHosted && !options.bundleRoot && { WORKSPACE_FILE_ENVIRONMENT: "local" }),
        BETTER_AUTH_SECRET: TEST_AUTH_SECRET,
        ...TEST_PROVIDER_BINDINGS,
        // Performance budgets measure the store as deployed, without outgoing row checks.
        ...(!options.bulkTasksHost && { SIGO_VERIFY_SYNC_CONTRACT: "1" }),
        ...options.bindings,
      },
      serviceBindings: {
        ...(options.workspaceBackups && { WORKSPACE_BACKUPS: "workspace-backups" }),
        RELAY_CONTROL: relayFault
          ? RELAY_CONTROL_OUTAGE
          : { name: RELAY, entrypoint: "RelayControl" },
        ...(!options.bundleRoot && { WORKSPACE_FILE_ARCHIVE: "file-archive" }),
      },
      ...outboundOptions,
    };
    if (options.selfHosted) {
      const { SIGO_RELAY_ORIGIN: _relayOrigin, ...bindings } = server.bindings;
      return {
        ...sharedOptions,
        workers: [
          {
            ...builtWorkerOptions("self-host", SERVER),
            d1Databases,
            r2Buckets,
            bindings,
            ...outboundOptions,
          },
          grantFixtureWorker,
        ],
      };
    }
    const relayBundle = builtWorkerOptions("relay", RELAY, undefined, options.bundleRoot);
    const relay = {
      ...relayBundle,
      ...((options.rejectStandbyRegistration ||
        options.rejectStandbyCommit ||
        options.restoreRetiredHost) && {
        modules: [
          {
            type: "ESModule" as const,
            path: join(relayBundle.modulesRoot, "legacy-entry.js"),
            contents: `
              import worker, { EnvironmentRelay as Relay } from "./index.js";
              export { RelayControl } from "./index.js";
              export class EnvironmentRelay extends Relay {
                constructor(ctx, env) {
                  super(ctx, env);
                  this.state = ctx;
                }
                restoreRetiredHost(linkGeneration) {
                  const [client, server] = Object.values(new WebSocketPair());
                  this.state.acceptWebSocket(server);
                  server.serializeAttachment({
                    role: "companion", generation: crypto.randomUUID(), linkGeneration, latencyMs: 0,
                  });
                  client.accept();
                }
                webSocketMessage(socket, message) {
                  if (${Boolean(options.rejectStandbyCommit)} && message === "standby-commit") {
                    socket.close(1011, "Fixture rejected standby commit");
                    return;
                  }
                  return super.webSocketMessage(socket, message);
                }
              }
              export default { fetch(request, env, ctx) {
                const url = new URL(request.url);
                if (${Boolean(options.rejectStandbyRegistration)} && url.pathname.endsWith("/host") && url.searchParams.has("standby"))
                  return new Response(null, { status: 404 });
                return worker.fetch(request, env, ctx);
              } };
            `,
          },
          ...relayBundle.modules,
        ],
      }),
      d1Databases,
      bindings: {
        SIGO_SERVICE_ORIGIN: origin.origin,
        ...(webOrigin !== "" && { SIGO_WEB_ORIGIN: webOrigin }),
      },
      // dispatchFetch reaches Relay by hostname; browser tests reach it on its own listen port.
      // With its own port both origins share the 127.0.0.1 hostname, so a hostname route would steal API requests.
      ...(options.relayPort === undefined
        ? { routes: [`${relayOrigin.hostname}/*`] }
        : { unsafeDirectSockets: [{ host: "127.0.0.1", port: options.relayPort }] }),
    };
    return {
      ...sharedOptions,
      workers: [
        server,
        relay,
        ...(options.workspaceBackups
          ? [
              {
                name: "workspace-backups",
                compatibilityDate: "2026-02-01",
                compatibilityFlags: ["nodejs_compat"],
                modules: true as const,
                script: readFileSync(
                  fileURLToPath(
                    new URL("../dist/test-backup/workspace-backup-host.js", import.meta.url).href,
                  ),
                  "utf8",
                ),
                bindings: {
                  ENVIRONMENT: "local",
                  POINT_SIGNING_KEY: randomUUID(),
                  SIGO_RELEASE_SHA: "a".repeat(40),
                },
                d1Databases,
                r2Buckets: {
                  ...r2Buckets,
                  FILES: archiveBucket,
                  POINTS: randomUUID(),
                  AUDIT: randomUUID(),
                  OPERATORS: randomUUID(),
                  READINESS: randomUUID(),
                },
                durableObjects: {
                  WORKSPACE_GRANTS: grantFixtureWorker.durableObjects.GRANTS,
                  WORKSPACE_STORE: grantFixtureWorker.durableObjects.STORE,
                  COLLAB_ROOM: grantFixtureWorker.durableObjects.ROOMS,
                },
              },
            ]
          : []),
        ...(!options.bundleRoot
          ? [
              {
                name: "file-archive",
                compatibilityDate: "2026-02-01",
                modules: true as const,
                script: readFileSync(
                  fileURLToPath(
                    new URL("../dist/files/workspace-file-archive-worker.js", import.meta.url).href,
                  ),
                  "utf8",
                ),
                r2Buckets: { FILES: archiveBucket },
                bindings: { ENVIRONMENT: "local" },
              },
            ]
          : []),
        grantFixtureWorker,
        ...(options.bindings?.SIGO_PUBLIC_EXPLAINERS_ORIGIN
          ? [
              {
                ...builtWorkerOptions("explainer-public", "sigo-explainer-public"),
                serviceBindings: {
                  EXPLAINER_REPORT_INTAKE: { name: SERVER, entrypoint: "ExplainerReportIntake" },
                },
                r2Buckets: { EXPLAINER_PUBLIC_CONTENT: r2Buckets.EXPLAINER_PUBLIC_CONTENT },
                bindings: {
                  SIGO_PUBLIC_EXPLAINERS_ENABLED:
                    options.bindings.SIGO_PUBLIC_EXPLAINERS_ENABLED ?? "",
                },
                routes: [`${new URL(options.bindings.SIGO_PUBLIC_EXPLAINERS_ORIGIN).hostname}/*`],
              },
            ]
          : []),
        ...(relayFault
          ? [
              {
                ...relayControlOutage,
                bindings: {
                  CLEANUP_UNAVAILABLE: faults.relayCleanupUnavailable ?? false,
                  PUBLICATION_UNAVAILABLE: faults.relayPublicationUnavailable ?? false,
                },
              },
            ]
          : []),
      ],
    };
  }
  let faults: ServiceFaults = {
    ...(options.relayCleanupUnavailable && { relayCleanupUnavailable: true }),
    ...(options.relayPublicationUnavailable && { relayPublicationUnavailable: true }),
    ...(options.cloudStorageUnavailable && { cloudStorageUnavailable: true }),
    ...(options.explainerContentUnavailable && { explainerContentUnavailable: true }),
    ...(options.explainerPublicContentUnavailable && { explainerPublicContentUnavailable: true }),
  };
  const lifetime = new AbortController();
  let worker: Miniflare | undefined;
  let closing: Promise<void> | undefined;

  function currentWorker() {
    if (!worker) throw new Error("Test Service has no running Worker.");
    return worker;
  }

  async function releaseWorker() {
    if (!worker) return closing;
    const previous = worker;
    worker = undefined;
    closing = previous.dispose();
    try {
      await closing;
    } finally {
      closing = undefined;
    }
  }

  function startupSignal() {
    const startupTimeout = options.selfHosted ? 45_000 : STARTUP_TIMEOUT_MS;
    return AbortSignal.any([lifetime.signal, AbortSignal.timeout(startupTimeout)]);
  }

  async function startWorker() {
    const signal = startupSignal();
    signal.throwIfAborted();
    if (!existsSync(d1Persist)) await untilAborted(copyMigratedDatabase(d1Persist), signal);
    const replacement = new Miniflare(config(faults));
    worker = replacement;
    try {
      await waitForWorkerOrigin(replacement, signal);
      if (options.persistRoot) {
        // The persisted data can be older than the newest migration.
        const database = await untilAborted(replacement.getD1Database("DB"), signal);
        await untilAborted(applyPendingMigrations(database), signal);
      }
      signal.throwIfAborted();
    } catch (error) {
      await releaseWorker();
      throw error;
    }
  }

  async function restart(whileDown?: () => Promise<void>) {
    await releaseWorker();
    lifetime.signal.throwIfAborted();
    if (whileDown) await untilAborted(whileDown(), startupSignal());
    await startWorker();
  }

  async function send(url: URL, init: ServiceRequest) {
    const { ip = "198.51.100.1", headers = {}, ...rest } = init;
    const response = await currentWorker().dispatchFetch(url.href, {
      ...rest,
      headers: { ...headers, "cf-connecting-ip": ip },
      redirect: "manual",
    });
    // Convert to Node's global Response so tests do not mix in Miniflare's undici types.
    const body = await response.arrayBuffer();
    return new Response(body.byteLength ? body : null, {
      status: response.status,
      headers: [...response.headers],
    });
  }

  async function dispose() {
    lifetime.abort();
    try {
      await releaseWorker();
    } finally {
      if (temporaryRoot) rmSync(temporaryRoot, { recursive: true, force: true });
    }
  }

  try {
    await startWorker();
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    origin,
    relayOrigin,
    webOrigin,
    fetch: (path, init = {}) => send(new URL(path, origin), init),
    dispatchApi(path, init) {
      return currentWorker().dispatchFetch(new URL(path, origin).href, init);
    },
    // Miniflare routes the Relay origin by hostname; with its own listen port Relay is reached directly instead.
    async relayFetch(path, init = {}) {
      const url = new URL(path, relayOrigin);
      if (options.relayPort === undefined) return send(url, init);
      const { method, headers, body } = init;
      return fetch(url, {
        ...(method && { method }),
        ...(headers && { headers }),
        ...(body && { body }),
        redirect: "manual",
      });
    },
    dispatchRelay(path, init) {
      if (options.relayPort !== undefined)
        throw new Error(
          "dispatchRelay needs the hostname-routed Relay; connect to relayOrigin instead.",
        );
      return currentWorker().dispatchFetch(new URL(path, relayOrigin).href, init);
    },
    async sentEmails() {
      if (options.email !== "recording" && options.workspaceEntitlement !== "plan")
        throw new Error('sentEmails() needs email: "recording" or workspaceEntitlement: "plan".');
      const response = await send(new URL(SENT_EMAILS_PATH, origin), {});
      return recordedEmailsSchema.parse(await response.json());
    },
    async setEmailDelivery(mode) {
      if (options.email !== "recording")
        throw new Error('setEmailDelivery() needs email: "recording".');
      const response = await send(new URL(EMAIL_MODE_PATH, origin), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      if (response.status !== 200)
        throw new Error(`Failed to set test email mode: ${String(response.status)}`);
    },
    async setAccountPlan(plan, accountId) {
      if (options.workspaceEntitlement !== "plan")
        throw new Error('setAccountPlan() needs workspaceEntitlement: "plan".');
      const response = await send(new URL(SET_PLAN_PATH, origin), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan, ...(accountId ? { accountId } : {}) }),
      });
      if (response.status !== 200)
        throw new Error(`Failed to set test plan: ${String(response.status)}`);
    },
    async elapse(workspaceId, ms) {
      if (options.email !== "recording") throw new Error('elapse() needs email: "recording".');
      const namespace = await currentWorker().getDurableObjectNamespace("WORKSPACE_STORE", SERVER);
      const store = namespace.get(namespace.idFromName(workspaceId)) as unknown as {
        elapse(ms: number): Promise<number>;
      };
      return store.elapse(ms);
    },
    async restoreRetiredHost(environmentId, generation) {
      if (!options.restoreRetiredHost)
        throw new Error("Test Service cannot restore a retired host.");
      const namespace = await currentWorker().getDurableObjectNamespace("ENVIRONMENT_RELAY", RELAY);
      const relay = namespace.get(namespace.idFromName(environmentId)) as unknown as {
        restoreRetiredHost(value: string): Promise<void>;
      };
      await relay.restoreRetiredHost(generation);
    },
    d1: async () => {
      const worker = currentWorker();
      const db = await worker.getD1Database("DB", SERVER);
      bindGrantFixtures(db, worker);
      return db;
    },
    r2: () => currentWorker().getR2Bucket("CLOUD_STORAGE", SERVER),
    get miniflare() {
      return currentWorker();
    },
    async restart(whileDown) {
      if (!options.persistRoot) throw new Error("restart() needs persistRoot.");
      await restart(whileDown);
    },
    async reconfigure(next) {
      faults = next;
      if (options.persistRoot) await restart();
      else {
        const signal = startupSignal();
        signal.throwIfAborted();
        try {
          await untilAborted(currentWorker().setOptions(config(faults)), signal);
        } catch (error) {
          await releaseWorker();
          throw error;
        }
      }
    },
    dispose,
  };
}

/** Collect Set-Cookie headers and replay them as a Cookie request header like a browser. */
export class CookieJar {
  private cookies = new Map<string, string>();

  store(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const index = pair.indexOf("=");
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (/max-age=0/i.test(line) || !value) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  header() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}
