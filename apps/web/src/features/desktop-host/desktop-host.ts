import {
  createdPersonalAccessTokenSchema,
  type CreatedPersonalAccessToken,
  type CreatePersonalAccessToken,
} from "@sigo/accounts/contract";
import {
  createDesktopBridgeClient,
  DESKTOP_BRIDGE_GLOBAL_KEY,
  DesktopBridgeActionError,
  SensitiveActionErrorCode,
  type DesktopBridgeAccountSnapshot,
  type DesktopBridgeClient,
  type DesktopBridgeTransport,
} from "@sigo/desktop-bridge";
import { readRelayOrigin } from "@sigo/relay/contract";

export { DesktopBridgeActionError, SensitiveActionErrorCode };

declare global {
  interface Window {
    sigoDesktopBridge?: unknown;
  }
}

export interface DesktopHost {
  readonly host: "desktop";
  readonly serviceOrigin: URL | undefined;
  readonly client: DesktopBridgeClient;
  getSnapshot(): DesktopBridgeAccountSnapshot;
  subscribe(listener: () => void): () => void;
  getToken(options?: {
    readonly forceRefresh?: boolean | undefined;
    readonly serviceOrigin?: string | undefined;
  }): Promise<string | undefined>;
  requestNativeSignIn(reason: string, serviceOrigin?: string): void;
  signOut(serviceOrigin?: string): void;
  authenticatedFetch(service: URL): (request: Request) => Promise<Response>;
  createPersonalAccessToken(
    input: CreatePersonalAccessToken,
    serviceOrigin?: string,
  ): Promise<CreatedPersonalAccessToken>;
  deleteAccount(serviceOrigin?: string): Promise<void>;
  dispose(): void;
}

function isDesktopBridgeTransport(value: unknown): value is DesktopBridgeTransport {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.host === "desktop" &&
    typeof candidate.send === "function" &&
    typeof candidate.subscribe === "function" &&
    (candidate.serviceOrigin === undefined || typeof candidate.serviceOrigin === "string")
  );
}

/** Reads the injected `sigo.desktop_bridge.v1` transport on `window` when running inside a native Web surface. */
export function readDesktopHostTransport(): DesktopBridgeTransport | undefined {
  if (typeof window === "undefined") return undefined;
  const candidate = (window as unknown as Record<string, unknown>)[DESKTOP_BRIDGE_GLOBAL_KEY];
  return isDesktopBridgeTransport(candidate) ? candidate : undefined;
}

/** Defense-in-depth check used to gate off browser `localStorage` token reads/writes in `host: "desktop"` mode. */
export function hasDesktopHostTransport(): boolean {
  return readDesktopHostTransport() !== undefined;
}

function isIdempotentMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === "GET" || upper === "HEAD";
}

function sendWithBearer(jwt: string, base: Request): Promise<Response> {
  const headers = new Headers(base.headers);
  headers.set("Authorization", `Bearer ${jwt}`);
  return fetch(new Request(base, { headers }));
}

/** Wraps a `DesktopBridgeTransport` in a session-aware Desktop Web surface host controller. */
export function createDesktopHost(transport: DesktopBridgeTransport): DesktopHost {
  const client = createDesktopBridgeClient(transport);
  const configuredService = readRelayOrigin(transport.serviceOrigin);
  let signInRequestedForOrigin: string | undefined;

  const unsubscribeReset = client.subscribe(() => {
    if (client.getSnapshot().status === "authenticated") {
      signInRequestedForOrigin = undefined;
    }
  });

  function requestNativeSignIn(reason: string, serviceOrigin?: string) {
    const target = serviceOrigin ?? configuredService?.origin ?? "";
    client.requestNativeSignIn(reason, target);
  }

  function requestNativeSignInOnce(reason: string, serviceOrigin?: string) {
    const target = serviceOrigin ?? configuredService?.origin ?? "";
    if (signInRequestedForOrigin === target) return;
    signInRequestedForOrigin = target;
    client.requestNativeSignIn(reason, target);
  }

  async function getToken(options?: {
    readonly forceRefresh?: boolean | undefined;
    readonly serviceOrigin?: string | undefined;
  }): Promise<string | undefined> {
    const targetOrigin = options?.serviceOrigin ?? configuredService?.origin;
    const token = await client.getAccountToken({
      ...(options?.forceRefresh !== undefined && { forceRefresh: options.forceRefresh }),
      ...(targetOrigin !== undefined && { serviceOrigin: targetOrigin }),
    });
    if (!token) {
      requestNativeSignInOnce(options?.forceRefresh ? "expired" : "unauthenticated", targetOrigin);
    }
    return token;
  }

  function authenticatedFetch(service: URL): (request: Request) => Promise<Response> {
    return async (request) => {
      const token = await getToken({ serviceOrigin: service.origin });
      if (!token) {
        return new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      const retryCandidate = isIdempotentMethod(request.method) ? request.clone() : undefined;
      const response = await sendWithBearer(token, request);
      if (response.status !== 401 || !retryCandidate) return response;
      const refreshed = await getToken({ forceRefresh: true, serviceOrigin: service.origin });
      if (!refreshed || refreshed === token) return response;
      return sendWithBearer(refreshed, retryCandidate);
    };
  }

  return {
    host: "desktop",
    serviceOrigin: configuredService,
    client,
    getSnapshot() {
      return client.getSnapshot();
    },
    subscribe(listener) {
      return client.subscribe(listener);
    },
    getToken,
    requestNativeSignIn,
    signOut(serviceOrigin) {
      signInRequestedForOrigin = undefined;
      client.requestSignOut(serviceOrigin ?? configuredService?.origin);
    },
    authenticatedFetch,
    async createPersonalAccessToken(input, serviceOrigin) {
      const created = await client.createPersonalAccessToken(
        input,
        serviceOrigin ?? configuredService?.origin,
      );
      return createdPersonalAccessTokenSchema.parse(created);
    },
    async deleteAccount(serviceOrigin) {
      await client.sendSensitiveAction(
        { case: "deleteAccount", value: {} },
        serviceOrigin ?? configuredService?.origin,
      );
    },
    dispose() {
      unsubscribeReset();
      client.dispose();
    },
  };
}

/** Detects and constructs the active `DesktopHost` when running inside an NSH Web surface. */
export function readDesktopHost(): DesktopHost | undefined {
  const transport = readDesktopHostTransport();
  return transport ? createDesktopHost(transport) : undefined;
}
