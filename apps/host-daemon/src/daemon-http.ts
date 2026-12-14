import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { LocalOwnerAuth } from "@sigo/access/server";
import { ENVIRONMENT_HELLO_PATH } from "@sigo/environment/contract";
import { environmentName, loadRelayIdentity } from "@sigo/environment/server";
import type { Notifications } from "@sigo/notifications/server";
import { LOCAL_CHANNEL_PATH } from "@sigo/relay/contract";

import { AccessUnavailable, type AccessAuthority } from "./access-authority.ts";
import { AccountLinker } from "./account-link.ts";
import type { ChannelCaller } from "./api-context.ts";
import { botRuntimeRoute } from "./bot-runtime-routes.ts";
import { CLI_AGENT_READ_PATH, CLI_AGENT_WRITE_PATH } from "./cli-agent-contract.ts";
import { serveCliAgentTarget } from "./cli-agent-remote.ts";
import type { createCliAgent } from "./cli-agent.ts";
import { CLI_TERMINAL_WRITE_PATH } from "./cli-terminal-write-contract.ts";
import { serveCliTerminalWriteTarget } from "./cli-terminal-write-remote.ts";
import type { createCliTerminalWrite } from "./cli-terminal-write.ts";
import { refuse, type HostDaemonOptions as _HostDaemonOptions } from "./daemon-contract.ts";
import { readJson, reject, send, type ApiRequest, type ApiResponse } from "./http-io.ts";
import {
  handleApi,
  handleLocalSession,
  channelMayDispatch,
  type ApiCaller,
  type LazySubsystem,
} from "./http.ts";
import { checkRemoteComputerLink } from "./remote-computer-access.ts";

type OwnerCaller = Extract<ApiCaller, { kind: "owner" }>;
import type { LivePreviewBroker } from "./live-preview.ts";
import { API_HEADERS, loopbackRefusal, pageHeaders, readPageOrigins } from "./loopback.ts";
import { serveProtocolHello } from "./protocol-http.ts";
import {
  CLI_COMPUTER_STATUS_PATH,
  REMOTE_RUNTIME_UPDATE_PATH,
  channelRuntimeUpdateSchema,
} from "./remote-computer-contract.ts";
import type { RuntimeSupervisor } from "./runtime-supervisor.ts";
import { markLocalEnvironment, WebAssets } from "./web-assets.ts";

export interface DaemonHttpOptions {
  readonly options: import("./daemon-contract.ts").HostDaemonOptions;
  readonly stateDirectory: string;
  readonly environmentId: string;
  readonly identity: Awaited<ReturnType<typeof loadRelayIdentity>>;
  readonly shutdown: AbortSignal;
  readonly access: AccessAuthority;
  readonly notifications: Notifications;
  readonly log: (message: string) => void;
  readonly port: () => number;
  readonly origin: () => URL;
  readonly protocol: () => ReturnType<typeof import("@sigo/environment/contract").environmentHello>;
  readonly getRuntimeSupervisor: () => RuntimeSupervisor | undefined;
  readonly loadLivePreview: () => Promise<LivePreviewBroker>;
  readonly lazySubsystemsFor: (path: string) => readonly LazySubsystem[];
  readonly loadSubsystems: (needs: readonly LazySubsystem[]) => Promise<void>;
  readonly apiOptions: () => Parameters<typeof handleApi>[3];
  readonly watchCore: (controller: AbortController) => () => void;
  readonly onLinked: () => void;
  readonly serviceOrigin: () => URL | undefined;
  readonly serveTerminalWrite: ReturnType<typeof createCliTerminalWrite>;
  readonly serveAgent: ReturnType<typeof createCliAgent>;
}

/** Local loopback HTTP listener: Local owner sessions, assets, device-only routes, and the Workbench API. */
export interface DaemonHttp {
  readonly serve: (request: IncomingMessage, response: ServerResponse) => void;
  readonly localOwner: LocalOwnerAuth;
  readonly accountLink: AccountLinker;
  dispatchApi(request: ApiRequest, response: ApiResponse, caller: ApiCaller): Promise<void>;
  trackChannel(work: Promise<void>): Promise<void>;
  readonly pageOrigins: ReturnType<typeof readPageOrigins>;
  localOwnerCaller(cookie: string | undefined): OwnerCaller | undefined;
  pendingApis(): readonly Promise<void>[];
}

export function createDaemonHttp(deps: DaemonHttpOptions): DaemonHttp {
  const { options, stateDirectory, environmentId, identity, shutdown, access, log } = deps;
  const watchCore = deps.watchCore;
  const pendingApi = new Set<Promise<void>>();

  // Local owner (ADR-0014): current round's credential is written to the state directory after listen starts; Relay tunnel requests are identified by the in-memory tunnel key.
  const localOwner = new LocalOwnerAuth(stateDirectory, options.localSecret);
  const pageOrigins = readPageOrigins(options.pageOrigins);
  const assetsDirectory =
    options.webAssets ?? dirname(fileURLToPath(import.meta.resolve("@sigo/web/assets")));
  const assets = new WebAssets(assetsDirectory, {
    headers: pageHeaders(assetsDirectory),
    // Linked Account's Service changes upon linking, so read it dynamically on each shell serve.
    transformShell: (html) => markLocalEnvironment(html, environmentId, deps.serviceOrigin()),
  });
  // Reconnect Relay with the new link once linked to an account (refreshRelay is defined after listen starts and invoked via function hoisting).
  const accountLink = new AccountLinker({
    stateDirectory,
    name: environmentName(),
    signal: shutdown,
    onLinked: () => deps.onLinked(),
  });

  /** Local direct (non-Relay-tunnel) API caller: accepts only this instance's Local owner cookie. */
  function localCaller(request: IncomingMessage): OwnerCaller | undefined {
    return localOwnerCaller(request.headers.cookie);
  }

  function localOwnerCaller(cookie: string | undefined): OwnerCaller | undefined {
    const session = localOwner.session(cookie);
    return session
      ? { kind: "owner" as const, session, active: () => localOwner.has(session) }
      : undefined;
  }

  function track(handled: Promise<void>, response: ServerResponse) {
    const guarded = handled.catch((error: unknown) => {
      if (error instanceof AccessUnavailable) {
        if (!response.headersSent) return refuse(response, 503, "access_unavailable");
        response.destroy();
        return;
      }
      console.error(error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
    pendingApi.add(guarded);
    void guarded.then(() => pendingApi.delete(guarded));
  }

  let updateInFlight: Promise<unknown> | undefined;

  async function serveRemoteUpdate(
    request: ApiRequest,
    response: ApiResponse,
    channel: ChannelCaller,
  ) {
    if (request.method !== "POST") return reject(response, 405, "method_not_allowed");
    if (!channel.active()) return reject(response, 401, "session_required");
    const parsed = channelRuntimeUpdateSchema.safeParse(await readJson(request, 4096));
    if (!parsed.success) return reject(response, 400, "invalid_request");
    if (!options.allowRemoteWrites) return reject(response, 403, "remote_write_disabled");
    const update = options.updateRuntime;
    if (!update) return reject(response, 404, "update_unavailable");
    const signal = channel.lifetime;
    const currentLink = await checkRemoteComputerLink(
      { stateDirectory, environmentId, environmentKey: identity.publicKey },
      parsed.data,
      channel.publicKey,
      signal,
    );
    if (response.destroyed || signal.aborted) return;
    if (!currentLink?.()) return reject(response, 409, "link_changed");
    if (!channel.active()) return reject(response, 401, "session_required");
    if (!updateInFlight) {
      updateInFlight = Promise.resolve()
        .then(update)
        .catch(() => log("Signed remote runtime update failed."))
        .finally(() => {
          updateInFlight = undefined;
        });
    }
    send(response, 202, { started: true });
  }

  function serve(request: IncomingMessage, response: ServerResponse) {
    const runtimeSupervisor = deps.getRuntimeSupervisor();
    const refusal = loopbackRefusal(
      { method: request.method, host: request.headers.host, origin: request.headers.origin },
      deps.port(),
      pageOrigins,
    );
    const path = request.url ?? "/";
    if (!path.startsWith("/api/")) {
      if (refusal) {
        for (const [name, value] of Object.entries(API_HEADERS)) response.setHeader(name, value);
        return refuse(response, 403, refusal);
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        for (const [name, value] of Object.entries(API_HEADERS)) response.setHeader(name, value);
        response.setHeader("Allow", "GET, HEAD");
        return refuse(response, 405, "method_not_allowed");
      }
      if (path.startsWith("/preview/")) {
        track(
          runtimeSupervisor
            ? runtimeSupervisor.previewHttp(request, response)
            : deps
                .loadLivePreview()
                .then((broker) => broker.handleMainOriginHttp(request, response)),
          response,
        );
        return;
      }
      const pathname = new URL(path, deps.origin()).pathname;
      track(
        assets.serve(pathname).then(async (reply) => {
          response.writeHead(reply.status, Object.fromEntries(reply.headers));
          if (request.method === "HEAD") response.end();
          else response.end(Buffer.from(await reply.arrayBuffer()));
        }),
        response,
      );
      return;
    }
    for (const [name, value] of Object.entries(API_HEADERS)) response.setHeader(name, value);
    if (refusal) return refuse(response, 403, refusal);
    if (path === "/api/local/session") {
      track(handleLocalSession(request, response, localOwner), response);
      return;
    }
    const caller = localCaller(request);
    // Direct API calls require the Local owner cookie.
    if (!caller) {
      request.resume();
      return refuse(response, 403, "local_owner_required");
    }
    if (path === LOCAL_CHANNEL_PATH && caller.kind === "owner") {
      if (request.method !== "POST") return refuse(response, 405, "method_not_allowed");
      request.resume();
      response.writeHead(204).end();
      return;
    }
    if (path === ENVIRONMENT_HELLO_PATH) {
      track(
        serveProtocolHello(request, response, {
          ...deps.protocol(),
        }),
        response,
      );
      return;
    }
    track(dispatchApi(request, response, caller), response);
  }

  async function dispatchApi(request: ApiRequest, response: ApiResponse, caller: ApiCaller) {
    const path = request.url ?? "/";
    if (caller.kind === "channel" && !channelMayDispatch(caller, path))
      return reject(response, 401, "session_required");
    const channel = caller.kind === "channel" ? caller : undefined;
    if (path === CLI_COMPUTER_STATUS_PATH && channel) {
      return send(response, 200, {
        ...deps.protocol(),
      });
    }
    if (
      path === CLI_TERMINAL_WRITE_PATH ||
      path === CLI_AGENT_READ_PATH ||
      path === CLI_AGENT_WRITE_PATH ||
      path === REMOTE_RUNTIME_UPDATE_PATH
    ) {
      if (caller.kind === "owner") return reject(response, 403, "device_only");
      const target = {
        stateDirectory,
        environmentId,
        environmentKey: identity.publicKey,
        allowWrites: options.allowRemoteWrites === true,
      };
      if (path === CLI_TERMINAL_WRITE_PATH)
        return serveCliTerminalWriteTarget(
          request,
          response,
          {
            ...target,
            serve: deps.serveTerminalWrite,
          },
          caller,
        );
      if (path === REMOTE_RUNTIME_UPDATE_PATH) return serveRemoteUpdate(request, response, caller);
      return serveCliAgentTarget(
        request,
        response,
        {
          ...target,
          serve: deps.serveAgent,
          recordReplied: (device, answered) => deps.notifications.recordReplied(device, answered),
        },
        caller,
      );
    }
    const runtimeSupervisor = deps.getRuntimeSupervisor();
    const workerRoute = runtimeSupervisor && botRuntimeRoute(path);
    if (runtimeSupervisor && workerRoute) {
      return runtimeSupervisor.serveRoute(request, response, workerRoute, caller, {
        access,
        origin: deps.origin(),
        watchCore,
      });
    }
    const needs = deps.lazySubsystemsFor(path);
    if (needs.length > 0) await deps.loadSubsystems(needs);
    return handleApi(request, response, caller, deps.apiOptions());
  }

  function trackChannel(work: Promise<void>): Promise<void> {
    pendingApi.add(work);
    return work.finally(() => pendingApi.delete(work));
  }

  return {
    serve,
    localOwner,
    accountLink,
    dispatchApi,
    trackChannel,
    pageOrigins,
    localOwnerCaller,
    pendingApis: () => [...pendingApi],
  };
}
