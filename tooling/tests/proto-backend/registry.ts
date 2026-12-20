import {
  CoreHealthState,
  CoreSourceKind,
  RelayHealthState,
} from "../../../packages/daemon-protocol/src/index.ts";
import { connectProtoLocalDaemon, openProtoLocalRecordsChannel } from "./local-client.ts";
import { ProtoBackendNotImplementedError } from "./switch.ts";

export interface ProtoLocalOwnerContext {
  readonly stateDirectory: string;
  readonly origin: string;
  readonly signal?: AbortSignal;
}

export type ProtoLocalOwnerRouteHandler = (
  context: ProtoLocalOwnerContext,
  body: unknown,
) => Promise<Response>;

export type ProtoDeviceRequestHandler = (
  target: unknown,
  path: string,
  body: unknown,
  session?: unknown,
) => Promise<{ status: number; body: unknown; session: unknown }>;

export type ProtoDeviceStreamHandler = (
  target: unknown,
  path: string,
  body: unknown,
  session?: unknown,
) => Promise<{ status: number; lines: AsyncGenerator; close(): void }>;

export type ProtoChannelOpener<TArgs extends unknown[], TResult> = (
  ...args: TArgs
) => Promise<TResult>;

export interface ProtoBackendRegistry {
  registerLocalOwnerRoute(path: string, handler: ProtoLocalOwnerRouteHandler): void;
  registerDeviceRequestHandler(path: string, handler: ProtoDeviceRequestHandler): void;
  registerDeviceStreamHandler(path: string, handler: ProtoDeviceStreamHandler): void;
  registerLocalOrigin(origin: string, stateDirectory: string): void;
  resolveStateDirectoryForOrigin(origin: string): string | undefined;
  dispatchLocalOwner(
    context: ProtoLocalOwnerContext,
    path: string,
    body?: unknown,
  ): Promise<Response>;
  dispatchDeviceRequest(
    target: unknown,
    path: string,
    body?: unknown,
    session?: unknown,
  ): Promise<{ status: number; body: unknown; session: unknown }>;
  dispatchDeviceStream(
    target: unknown,
    path: string,
    body?: unknown,
    session?: unknown,
  ): Promise<{ status: number; lines: AsyncGenerator; close(): void }>;
  openLocalRecords(
    origin: string,
    cookie?: string,
  ): ReturnType<typeof openProtoLocalRecordsChannel>;
  setFilesChannelOpeners(openers: {
    readonly loopback?: ProtoChannelOpener<[string, string | undefined, unknown?], unknown>;
    readonly relay?: ProtoChannelOpener<[unknown, unknown, unknown, unknown?], unknown>;
  }): void;
  setConversationsChannelOpeners(openers: {
    readonly loopback?: ProtoChannelOpener<[string, string | undefined], unknown>;
    readonly relay?: ProtoChannelOpener<[unknown, unknown, unknown, unknown?], unknown>;
  }): void;
  openLoopbackFiles(
    origin: string,
    cookie: string | undefined,
    options?: unknown,
  ): Promise<unknown>;
  openRelayFiles(
    target: unknown,
    device: unknown,
    session: unknown,
    proof?: unknown,
  ): Promise<unknown>;
  openLoopbackConversations(origin: string, cookie: string | undefined): Promise<unknown>;
  openRelayConversations(
    target: unknown,
    device: unknown,
    session: unknown,
    proof?: unknown,
  ): Promise<unknown>;
}

const PROTO_COOKIE_PREFIX = "sigo-proto-state=";

export function encodeProtoOwnerCookie(stateDirectory: string): string {
  return `${PROTO_COOKIE_PREFIX}${Buffer.from(stateDirectory, "utf8").toString("base64url")}`;
}

export function decodeProtoOwnerCookie(cookie: string | undefined): string | undefined {
  if (!cookie) return undefined;
  for (const part of cookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(PROTO_COOKIE_PREFIX)) {
      const encoded = trimmed.slice(PROTO_COOKIE_PREFIX.length);
      if (encoded) return Buffer.from(encoded, "base64url").toString("utf8");
    }
  }
  return undefined;
}

async function withLocalClient<T>(
  context: ProtoLocalOwnerContext,
  run: (client: Awaited<ReturnType<typeof connectProtoLocalDaemon>>) => Promise<T>,
): Promise<T> {
  const client = await connectProtoLocalDaemon(context.stateDirectory);
  try {
    return await run(client);
  } finally {
    client.close();
  }
}

function coreHealthName(state: CoreHealthState | undefined): string {
  switch (state) {
    case CoreHealthState.REACHABLE:
      return "reachable";
    case CoreHealthState.UNREACHABLE:
      return "unreachable";
    case CoreHealthState.NOT_FOUND:
      return "not_found";
    default:
      return "unknown";
  }
}

function coreSourceName(source: CoreSourceKind | undefined): string {
  switch (source) {
    case CoreSourceKind.EXPLICIT:
      return "explicit";
    case CoreSourceKind.SELECTED:
      return "selected";
    case CoreSourceKind.SCANNED:
      return "scanned";
    default:
      return "unknown";
  }
}

function relayHealthName(state: RelayHealthState): string {
  switch (state) {
    case RelayHealthState.CONNECTED:
      return "connected";
    case RelayHealthState.DISCONNECTED:
      return "disconnected";
    case RelayHealthState.UNCONFIGURED:
      return "unconfigured";
    default:
      return "unknown";
  }
}

function registerDefaultLocalOwnerRoutes(registry: ProtoBackendRegistry): void {
  registry.registerLocalOwnerRoute("/api/protocol/hello", async (context) => {
    const hello = await withLocalClient(context, (client) =>
      client.hello({
        ...(context.signal && { callOptions: { signal: context.signal } }),
      }),
    );
    return Response.json({
      protocolVersion: hello.protocolVersion,
      appVersion: hello.appVersion,
      features: hello.features,
      daemon: hello.daemon ?? null,
      degraded: hello.degraded,
    });
  });

  registry.registerLocalOwnerRoute("/api/companion", async (context) => {
    const status = await withLocalClient(context, (client) =>
      client.status(context.signal ? { signal: context.signal } : undefined),
    );
    return Response.json({
      daemon: status.daemon ?? null,
      linkState: status.linkState,
      serviceOrigin: status.serviceOrigin,
      trustedDevices: status.trustedDevices,
      workbenchOrigin: status.workbenchOrigin,
      degraded: status.degraded,
    });
  });

  registry.registerLocalOwnerRoute("/api/diagnostics", async (context) => {
    const diagnostics = await withLocalClient(context, (client) =>
      client.diagnostics(context.signal ? { signal: context.signal } : undefined),
    );
    return Response.json({
      daemon: diagnostics.daemon ?? null,
      core: {
        state: coreHealthName(diagnostics.core?.state),
        source: coreSourceName(diagnostics.core?.source),
      },
      relay: relayHealthName(diagnostics.relay),
      degraded: diagnostics.degraded,
    });
  });

  registry.registerLocalOwnerRoute("/api/terminals", async (context) => {
    const { catalog } = await withLocalClient(context, (client) =>
      client.listCatalog(context.signal ? { signal: context.signal } : undefined),
    );
    return Response.json({
      environmentId: catalog?.environmentId ?? "",
      name: catalog?.name ?? "",
      cores: (catalog?.targets ?? []).map((target) => ({
        coreId: target.id,
        name: target.name,
        terminals: target.terminals.map((terminal) => ({
          terminalId: terminal.terminalId,
          name: terminal.name || null,
          title: terminal.title,
          state: terminal.state === "finished" || terminal.state === "exited" ? "finished" : "live",
        })),
      })),
    });
  });
}

/**
 * Create an extensible proto test-helper backend registry.
 *
 * Wave 6A registers `hello`, `status`, `diagnostics`, `/api/terminals` catalog, and local
 * Unix-socket terminal records. Future capability slices (`SIGO-830`, `SIGO-832`, `SIGO-836`, etc.)
 * register their additional routes and channel openers on `defaultProtoBackendRegistry`.
 */
export function createProtoBackendRegistry(): ProtoBackendRegistry {
  const localOwnerRoutes = new Map<string, ProtoLocalOwnerRouteHandler>();
  const deviceRequestHandlers = new Map<string, ProtoDeviceRequestHandler>();
  const deviceStreamHandlers = new Map<string, ProtoDeviceStreamHandler>();
  const localOrigins = new Map<string, string>();
  let loopbackFilesOpener:
    | ProtoChannelOpener<[string, string | undefined, unknown?], unknown>
    | undefined;
  let relayFilesOpener:
    | ProtoChannelOpener<[unknown, unknown, unknown, unknown?], unknown>
    | undefined;
  let loopbackConversationsOpener:
    | ProtoChannelOpener<[string, string | undefined], unknown>
    | undefined;
  let relayConversationsOpener:
    | ProtoChannelOpener<[unknown, unknown, unknown, unknown?], unknown>
    | undefined;

  const registry: ProtoBackendRegistry = {
    registerLocalOwnerRoute(path, handler) {
      localOwnerRoutes.set(path, handler);
    },
    registerDeviceRequestHandler(path, handler) {
      deviceRequestHandlers.set(path, handler);
    },
    registerDeviceStreamHandler(path, handler) {
      deviceStreamHandlers.set(path, handler);
    },
    registerLocalOrigin(origin, stateDirectory) {
      let key = origin;
      try {
        key = new URL(origin).origin;
      } catch {
        // After ADR-0087 loopback retirement, `daemon.origin` is the Unix socket path (`daemon.sock`).
      }
      localOrigins.set(key, stateDirectory);
    },
    resolveStateDirectoryForOrigin(origin) {
      try {
        return localOrigins.get(new URL(origin).origin) ?? localOrigins.get(origin);
      } catch {
        return localOrigins.get(origin);
      }
    },
    async dispatchLocalOwner(context, path, body = {}) {
      const handler = localOwnerRoutes.get(path);
      if (!handler) throw new ProtoBackendNotImplementedError("localOwnerFetch", path);
      return handler(context, body);
    },
    async dispatchDeviceRequest(target, path, body = {}, session) {
      const handler = deviceRequestHandlers.get(path);
      if (!handler) throw new ProtoBackendNotImplementedError("environmentRequest", path);
      return handler(target, path, body, session);
    },
    async dispatchDeviceStream(target, path, body = {}, session) {
      const handler = deviceStreamHandlers.get(path);
      if (!handler) throw new ProtoBackendNotImplementedError("environmentStream", path);
      return handler(target, path, body, session);
    },
    async openLocalRecords(origin, cookie) {
      const encodedStateDirectory = decodeProtoOwnerCookie(cookie);
      const stateDirectory =
        encodedStateDirectory ?? registry.resolveStateDirectoryForOrigin(origin);
      if (!stateDirectory) {
        throw new Error(
          `Proto local records channel requires a registered state directory for ${origin}. ` +
            `Call localOwnerFetch(stateDir, origin), startLocalEnvironment(...), or defaultProtoBackendRegistry.registerLocalOrigin(origin, stateDir) first.`,
        );
      }
      return openProtoLocalRecordsChannel(stateDirectory);
    },
    setFilesChannelOpeners(openers) {
      if (openers.loopback) loopbackFilesOpener = openers.loopback;
      if (openers.relay) relayFilesOpener = openers.relay;
    },
    setConversationsChannelOpeners(openers) {
      if (openers.loopback) loopbackConversationsOpener = openers.loopback;
      if (openers.relay) relayConversationsOpener = openers.relay;
    },
    async openLoopbackFiles(origin, cookie, options) {
      if (!loopbackFilesOpener) {
        throw new ProtoBackendNotImplementedError("openLoopbackFilesChannel", origin);
      }
      return loopbackFilesOpener(origin, cookie, options);
    },
    async openRelayFiles(target, device, session, proof) {
      if (!relayFilesOpener) {
        throw new ProtoBackendNotImplementedError("openRelayFilesChannel", "/api/files/channel");
      }
      return relayFilesOpener(target, device, session, proof);
    },
    async openLoopbackConversations(origin, cookie) {
      if (!loopbackConversationsOpener) {
        throw new ProtoBackendNotImplementedError("openLoopbackConversationsChannel", origin);
      }
      return loopbackConversationsOpener(origin, cookie);
    },
    async openRelayConversations(target, device, session, proof) {
      if (!relayConversationsOpener) {
        throw new ProtoBackendNotImplementedError(
          "openRelayConversationsChannel",
          "/api/conversations/channel",
        );
      }
      return relayConversationsOpener(target, device, session, proof);
    },
  };

  registerDefaultLocalOwnerRoutes(registry);
  return registry;
}

/** Shared singleton registry consumed by protocol-agnostic helpers in `tooling/tests/`. */
export const defaultProtoBackendRegistry: ProtoBackendRegistry = createProtoBackendRegistry();
