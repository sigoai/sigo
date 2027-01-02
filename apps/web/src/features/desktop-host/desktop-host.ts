import type { OwnerAccessAction, OwnerDevices } from "@sigo/access/contract";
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
  type DesktopBridgeDensity,
  type DesktopBridgeExplainerSummaryInput,
  type DesktopBridgeFocusEvent,
  type DesktopBridgeFocusStateEvent,
  type DesktopBridgeNavigateEvent,
  type DesktopBridgeOpenLivePreviewInput,
  type DesktopBridgeOpenTerminalPaneInput,
  type DesktopBridgePaletteSearchRequestEvent,
  type DesktopBridgePaletteSearchResponseInput,
  type DesktopBridgePreferences,
  type DesktopBridgeReportRightPanelInput,
  type DesktopBridgeReportWebRouteInput,
  type DesktopBridgeShortcutsSyncEvent,
  type DesktopBridgeTheme,
  type DesktopBridgeTransport,
} from "@sigo/desktop-bridge";
import { readRelayOrigin } from "@sigo/relay/contract";

import { pageRouteOr } from "../account/page-location.ts";
import {
  applyDesktopOwnerAccessAction,
  listDesktopOwnerDevices,
  registerActiveDesktopHost,
  unregisterActiveDesktopHost,
} from "./carrier-opener.ts";
import { createDesktopUpdate, type DesktopUpdate } from "./desktop-update.ts";
import {
  closeWebTabPool,
  createInitialWebTabPool,
  navigateWebTabPool,
  type WebTabPoolState,
} from "./desktop-web-tab-pool-state.ts";

export { DesktopBridgeActionError, SensitiveActionErrorCode };

declare global {
  interface Window {
    sigoDesktopBridge?: unknown;
  }
}

export interface DesktopTabFocusRestoreRequest {
  readonly tabId: string;
  readonly route: string;
  readonly restoreCaret: boolean;
  readonly generation: number;
}

export interface DesktopTabFocusController {
  captureActiveTab(): void;
  restoreTabFocus(request: DesktopTabFocusRestoreRequest): boolean;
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
    readonly signal?: AbortSignal | undefined;
  }): Promise<string | undefined>;
  requestNativeSignIn(reason: string, serviceOrigin?: string): void;
  signOut(serviceOrigin?: string): void;
  authenticatedFetch(service: URL): (request: Request) => Promise<Response>;
  createPersonalAccessToken(
    input: CreatePersonalAccessToken,
    serviceOrigin?: string,
  ): Promise<CreatedPersonalAccessToken>;
  deleteAccount(serviceOrigin?: string): Promise<void>;
  listOwnerDevices(environmentId?: string): Promise<OwnerDevices>;
  applyOwnerAccessAction(action: OwnerAccessAction, environmentId?: string): Promise<void>;
  openLivePreview(input: DesktopBridgeOpenLivePreviewInput): void;
  openTerminalPane(input: DesktopBridgeOpenTerminalPaneInput): void;
  reportWebRoute(input: DesktopBridgeReportWebRouteInput): void;
  updateActiveTabRoute(route: string): void;
  updateTabRoute(tabId: string, route: string): void;
  updatePreferences(input: {
    readonly theme?: DesktopBridgeTheme | undefined;
    readonly density?: DesktopBridgeDensity | undefined;
    readonly reducedMotion?: boolean | undefined;
  }): void;
  updateShortcuts(preferencesJson: string): void;
  notifyWebSurfaceReady(route: string, mountedTabs: number): void;
  reportExplainerSummary(input: DesktopBridgeExplainerSummaryInput): void;
  reportWaitingMentions(waiting: boolean): void;
  /** Opens the Command palette of the Desktop window on everything, with `query` already typed. */
  searchEverywhere(query: string): void;
  readonly update: DesktopUpdate;
  respondPaletteSearch(input: DesktopBridgePaletteSearchResponseInput): void;
  onNavigate(listener: (event: DesktopBridgeNavigateEvent) => void): () => void;
  onCloseTab(listener: (tabId: string) => void): () => void;
  reportRightPanel(input: DesktopBridgeReportRightPanelInput): void;
  /** The person asked for the panel beside the page of a tab. */
  onToggleRightPanel(listener: (tabId: string) => void): () => void;
  /** The person asked for `Find in view` while the page did not have the keyboard. */
  onFindInView(listener: () => void): () => void;
  /** The system browser came back from the sign-in to a connector. */
  onConnectorSignInReturned(listener: (answer: string) => void): () => void;
  onSyncPreferences(listener: (prefs: DesktopBridgePreferences) => void): () => void;
  onSyncShortcuts(listener: (event: DesktopBridgeShortcutsSyncEvent) => void): () => void;
  onFocusSurface(listener: (event: DesktopBridgeFocusEvent) => void): () => void;
  onFocusState(listener: (event: DesktopBridgeFocusStateEvent) => void): () => void;
  onPaletteSearchRequest(
    listener: (event: DesktopBridgePaletteSearchRequestEvent) => void,
  ): () => void;
  getTabPool(): WebTabPoolState;
  subscribeTabPool(listener: () => void): () => void;
  registerTabFocusController(controller: DesktopTabFocusController): () => void;
  captureActiveTabFocus(): void;
  restoreTabFocus(request: DesktopTabFocusRestoreRequest): boolean;
  getFocusGeneration(): number;
  isFocusGenerationCurrent(generation: number): boolean;
  isPageFocusSuspended(): boolean;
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
  const initialLocationRoute = pageRouteOr("/");
  let tabPool: WebTabPoolState = createInitialWebTabPool(initialLocationRoute);
  const tabPoolListeners = new Set<() => void>();
  const focusSurfaceListeners = new Set<(event: DesktopBridgeFocusEvent) => void>();
  const focusStateListeners = new Set<(event: DesktopBridgeFocusStateEvent) => void>();
  let tabFocusController: DesktopTabFocusController | undefined;
  let latestFocusGeneration = 0;
  let pageFocusSuspended = false;

  function emitTabPool() {
    for (const listener of tabPoolListeners) {
      listener();
    }
  }

  function updateTabRoute(tabId: string, route: string) {
    if (!tabPool.tabs.some((tab) => tab.tabId === tabId && tab.route !== route)) return;
    tabPool = {
      ...tabPool,
      tabs: tabPool.tabs.map((tab) => (tab.tabId === tabId ? { ...tab, route } : tab)),
    };
    emitTabPool();
  }

  const offTabNav = client.onNavigate((event) => {
    tabPool = navigateWebTabPool(tabPool, event);
    emitTabPool();
  });

  const offTabClose = client.onCloseTab((tabId) => {
    tabPool = closeWebTabPool(tabPool, tabId);
    emitTabPool();
  });

  const offFocusSurface = client.onFocusSurface((event) => {
    if (event.generation < latestFocusGeneration) return;
    latestFocusGeneration = Math.max(latestFocusGeneration, event.generation);
    for (const listener of focusSurfaceListeners) {
      listener(event);
    }
  });

  const offFocusState = client.onFocusState((event) => {
    if (event.generation < latestFocusGeneration) return;
    latestFocusGeneration = Math.max(latestFocusGeneration, event.generation);
    pageFocusSuspended = !event.pageFocused;
    for (const listener of focusStateListeners) {
      listener(event);
    }
  });

  const update = createDesktopUpdate(client);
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

  const getToken: DesktopHost["getToken"] = async (options) => {
    options?.signal?.throwIfAborted();
    const targetOrigin = options?.serviceOrigin ?? configuredService?.origin;
    const token = await client.getAccountToken({
      forceRefresh: options?.forceRefresh,
      serviceOrigin: targetOrigin,
    });
    options?.signal?.throwIfAborted();
    if (!token) {
      requestNativeSignInOnce(options?.forceRefresh ? "expired" : "unauthenticated", targetOrigin);
    }
    return token;
  };

  function authenticatedFetch(service: URL): (request: Request) => Promise<Response> {
    return async (request) => {
      const options = { serviceOrigin: service.origin, signal: request.signal };
      const token = await getToken(options);
      if (!token) {
        return new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      const retryCandidate = isIdempotentMethod(request.method) ? request.clone() : undefined;
      const response = await sendWithBearer(token, request);
      if (response.status !== 401 || !retryCandidate) return response;
      const refreshed = await getToken({ ...options, forceRefresh: true });
      if (!refreshed || refreshed === token) return response;
      return sendWithBearer(refreshed, retryCandidate);
    };
  }

  const host: DesktopHost = {
    host: "desktop",
    serviceOrigin: configuredService,
    client,
    getSnapshot: () => client.getSnapshot(),
    subscribe: (listener) => client.subscribe(listener),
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
    listOwnerDevices(environmentId = "") {
      return listDesktopOwnerDevices(host, environmentId);
    },
    applyOwnerAccessAction(action, environmentId = "") {
      return applyDesktopOwnerAccessAction(host, action, environmentId);
    },
    openLivePreview(input) {
      client.openLivePreview(input);
    },
    openTerminalPane(input) {
      client.openTerminalPane(input);
    },
    reportWebRoute(input) {
      client.reportWebRoute(input);
    },
    updateActiveTabRoute(route) {
      if (tabPool.activeTabId) updateTabRoute(tabPool.activeTabId, route);
    },
    updateTabRoute,
    updatePreferences(input) {
      client.updatePreferences(input);
    },
    updateShortcuts(preferencesJson) {
      client.updateShortcuts(preferencesJson);
    },
    notifyWebSurfaceReady(route, mountedTabs) {
      client.notifyWebSurfaceReady(route, mountedTabs);
      update.repeatUnsynced();
    },
    reportExplainerSummary(input) {
      client.reportExplainerSummary(input);
    },
    searchEverywhere: (query) => client.searchEverywhere(query),
    reportWaitingMentions(waiting) {
      client.reportWaitingMentions(waiting);
    },
    update,
    respondPaletteSearch(input) {
      client.respondPaletteSearch(input);
    },
    onNavigate(listener) {
      return client.onNavigate(listener);
    },
    onCloseTab(listener) {
      return client.onCloseTab(listener);
    },
    reportRightPanel(input) {
      client.reportRightPanel(input);
    },
    onToggleRightPanel: (listener) => client.onToggleRightPanel(listener),
    onFindInView: (listener) => client.onFindInView(listener),
    onConnectorSignInReturned(listener) {
      return client.onConnectorSignInReturned(listener);
    },
    onSyncPreferences(listener) {
      return client.onSyncPreferences(listener);
    },
    onSyncShortcuts(listener) {
      return client.onSyncShortcuts(listener);
    },
    onFocusSurface(listener) {
      focusSurfaceListeners.add(listener);
      return () => {
        focusSurfaceListeners.delete(listener);
      };
    },
    onFocusState(listener) {
      focusStateListeners.add(listener);
      return () => {
        focusStateListeners.delete(listener);
      };
    },
    onPaletteSearchRequest(listener) {
      return client.onPaletteSearchRequest(listener);
    },
    getTabPool() {
      return tabPool;
    },
    subscribeTabPool(listener) {
      tabPoolListeners.add(listener);
      return () => {
        tabPoolListeners.delete(listener);
      };
    },
    registerTabFocusController(controller) {
      tabFocusController = controller;
      return () => {
        if (tabFocusController === controller) {
          tabFocusController = undefined;
        }
      };
    },
    captureActiveTabFocus() {
      tabFocusController?.captureActiveTab();
    },
    restoreTabFocus(request) {
      if (!tabFocusController || !host.isFocusGenerationCurrent(request.generation)) return false;
      return tabFocusController.restoreTabFocus(request);
    },
    getFocusGeneration() {
      return latestFocusGeneration;
    },
    isFocusGenerationCurrent(generation) {
      return generation >= latestFocusGeneration;
    },
    isPageFocusSuspended() {
      return pageFocusSuspended;
    },
    dispose() {
      unregisterActiveDesktopHost(host);
      offTabNav();
      offTabClose();
      offFocusSurface();
      offFocusState();
      update.dispose();
      tabPoolListeners.clear();
      focusSurfaceListeners.clear();
      focusStateListeners.clear();
      tabFocusController = undefined;
      unsubscribeReset();
      client.dispose();
    },
  };
  registerActiveDesktopHost(host);
  return host;
}

/** Detects and constructs the active `DesktopHost` when running inside an NSH Web surface. */
export function readDesktopHost(): DesktopHost | undefined {
  const transport = readDesktopHostTransport();
  return transport ? createDesktopHost(transport) : undefined;
}
