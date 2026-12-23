import type { WebToNativeInit } from "./codec.ts";
import {
  PaletteSearchItemKind,
  SensitiveActionErrorCode,
  type NativeToWeb,
} from "./gen/sigo/desktop_bridge/v1/desktop_bridge_pb.ts";
import { fromProtoDensity, fromProtoTheme, toProtoDensity, toProtoTheme } from "./preferences.ts";
import {
  DesktopBridgeActionError,
  DesktopBridgeProtocolError,
  type DesktopBridgeCarrierEvent,
  type DesktopBridgeDensity,
  type DesktopBridgeExplainerSummaryInput,
  type DesktopBridgeFocusEvent,
  type DesktopBridgeFocusStateEvent,
  type DesktopBridgeNavigateEvent,
  type DesktopBridgeOpenLivePreviewInput,
  type DesktopBridgeOpenTerminalPaneInput,
  type DesktopBridgePaletteSearchItemKind,
  type DesktopBridgePaletteSearchRequestEvent,
  type DesktopBridgePaletteSearchResponseInput,
  type DesktopBridgePreferences,
  type DesktopBridgeReportWebRouteInput,
  type DesktopBridgeShortcutsSyncEvent,
  type DesktopBridgeTheme,
  type OwnerAccessActionInit,
} from "./types.ts";

export interface DesktopBridgeEventBus {
  dispatch(envelope: NativeToWeb): void;
  onNavigate(listener: (event: DesktopBridgeNavigateEvent) => void): () => void;
  onCloseTab(listener: (tabId: string) => void): () => void;
  onSyncPreferences(listener: (prefs: DesktopBridgePreferences) => void): () => void;
  onSyncShortcuts(listener: (event: DesktopBridgeShortcutsSyncEvent) => void): () => void;
  onFocusSurface(listener: (event: DesktopBridgeFocusEvent) => void): () => void;
  onFocusState(listener: (event: DesktopBridgeFocusStateEvent) => void): () => void;
  onCarrierEvent(listener: (event: DesktopBridgeCarrierEvent) => void): () => void;
  onPaletteSearchRequest(
    listener: (event: DesktopBridgePaletteSearchRequestEvent) => void,
  ): () => void;
  clear(): void;
}

export function createDesktopBridgeEventBus(): DesktopBridgeEventBus {
  const navigateListeners = new Set<(event: DesktopBridgeNavigateEvent) => void>();
  const closeTabListeners = new Set<(tabId: string) => void>();
  const preferencesListeners = new Set<(prefs: DesktopBridgePreferences) => void>();
  const shortcutsListeners = new Set<(event: DesktopBridgeShortcutsSyncEvent) => void>();
  const focusListeners = new Set<(event: DesktopBridgeFocusEvent) => void>();
  const focusStateListeners = new Set<(event: DesktopBridgeFocusStateEvent) => void>();
  const carrierListeners = new Set<(event: DesktopBridgeCarrierEvent) => void>();
  const paletteSearchListeners = new Set<(event: DesktopBridgePaletteSearchRequestEvent) => void>();

  return {
    dispatch(envelope) {
      if (envelope.payload.case === "navigateWebSurface") {
        const nav = envelope.payload.value;
        const event: DesktopBridgeNavigateEvent = {
          ...(envelope.requestId ? { requestId: envelope.requestId } : {}),
          tabId: nav.tabId,
          route: nav.route,
          activate: nav.activate,
          peek: nav.peek,
        };
        for (const listener of navigateListeners) listener(event);
      } else if (envelope.payload.case === "closeWebTab") {
        const tabId = envelope.payload.value.tabId;
        for (const listener of closeTabListeners) listener(tabId);
      } else if (envelope.payload.case === "syncPreferences") {
        const sync = envelope.payload.value;
        const prefs: DesktopBridgePreferences = {
          theme: fromProtoTheme(sync.theme),
          density: fromProtoDensity(sync.density),
          reducedMotion: sync.reducedMotion,
        };
        for (const listener of preferencesListeners) listener(prefs);
      } else if (envelope.payload.case === "syncShortcuts") {
        const sync = envelope.payload.value;
        const event: DesktopBridgeShortcutsSyncEvent = {
          preferencesJson: sync.preferencesJson,
          globalKeystrokes: [...sync.globalKeystrokes],
        };
        for (const listener of shortcutsListeners) listener(event);
      } else if (envelope.payload.case === "focusWebSurface") {
        const focus = envelope.payload.value;
        const event: DesktopBridgeFocusEvent = {
          tabId: focus.tabId,
          restoreCaret: focus.restoreCaret,
          generation: Number(focus.generation),
          route: focus.route,
        };
        for (const listener of focusListeners) listener(event);
      } else if (envelope.payload.case === "webFocusState") {
        const state = envelope.payload.value;
        const event: DesktopBridgeFocusStateEvent = {
          pageFocused: state.pageFocused,
          generation: Number(state.generation),
        };
        for (const listener of focusStateListeners) listener(event);
      } else if (envelope.payload.case === "carrierStreamOpened") {
        const event: DesktopBridgeCarrierEvent = {
          kind: "opened",
          streamId: envelope.payload.value.streamId,
        };
        for (const listener of carrierListeners) listener(event);
      } else if (envelope.payload.case === "carrierStreamData") {
        const event: DesktopBridgeCarrierEvent = {
          kind: "data",
          streamId: envelope.payload.value.streamId,
          data: envelope.payload.value.data,
        };
        for (const listener of carrierListeners) listener(event);
      } else if (envelope.payload.case === "carrierStreamClosed") {
        const event: DesktopBridgeCarrierEvent = {
          kind: "closed",
          streamId: envelope.payload.value.streamId,
        };
        for (const listener of carrierListeners) listener(event);
      } else if (envelope.payload.case === "carrierStreamReset") {
        const reset = envelope.payload.value;
        const event: DesktopBridgeCarrierEvent = {
          kind: "reset",
          streamId: reset.streamId,
          statusCode: reset.statusCode,
          domainCode: reset.domainCode,
          message: reset.message,
        };
        for (const listener of carrierListeners) listener(event);
      } else if (envelope.payload.case === "paletteSearchRequest") {
        const req = envelope.payload.value;
        const event: DesktopBridgePaletteSearchRequestEvent = {
          requestId: envelope.requestId,
          query: req.query,
          limit: req.limit,
        };
        for (const listener of paletteSearchListeners) listener(event);
      }
    },
    onNavigate(listener) {
      navigateListeners.add(listener);
      return () => {
        navigateListeners.delete(listener);
      };
    },
    onCloseTab(listener) {
      closeTabListeners.add(listener);
      return () => {
        closeTabListeners.delete(listener);
      };
    },
    onSyncPreferences(listener) {
      preferencesListeners.add(listener);
      return () => {
        preferencesListeners.delete(listener);
      };
    },
    onSyncShortcuts(listener) {
      shortcutsListeners.add(listener);
      return () => {
        shortcutsListeners.delete(listener);
      };
    },
    onFocusSurface(listener) {
      focusListeners.add(listener);
      return () => {
        focusListeners.delete(listener);
      };
    },
    onFocusState(listener) {
      focusStateListeners.add(listener);
      return () => {
        focusStateListeners.delete(listener);
      };
    },
    onCarrierEvent(listener) {
      carrierListeners.add(listener);
      return () => {
        carrierListeners.delete(listener);
      };
    },
    onPaletteSearchRequest(listener) {
      paletteSearchListeners.add(listener);
      return () => {
        paletteSearchListeners.delete(listener);
      };
    },
    clear() {
      navigateListeners.clear();
      closeTabListeners.clear();
      preferencesListeners.clear();
      shortcutsListeners.clear();
      focusListeners.clear();
      focusStateListeners.clear();
      carrierListeners.clear();
      paletteSearchListeners.clear();
    },
  };
}

export interface DesktopBridgeWebSurfaceSenders {
  openLivePreview(input: DesktopBridgeOpenLivePreviewInput): void;
  openTerminalPane(input: DesktopBridgeOpenTerminalPaneInput): void;
  reportWebRoute(input: DesktopBridgeReportWebRouteInput): void;
  updatePreferences(input: {
    readonly theme?: DesktopBridgeTheme | undefined;
    readonly density?: DesktopBridgeDensity | undefined;
    readonly reducedMotion?: boolean | undefined;
  }): void;
  updateShortcuts(preferencesJson: string): void;
  notifyWebSurfaceReady(route: string, mountedTabs: number): void;
  reportExplainerSummary(input: DesktopBridgeExplainerSummaryInput): void;
  respondPaletteSearch(input: DesktopBridgePaletteSearchResponseInput): void;
}

function toProtoPaletteSearchItemKind(
  kind: DesktopBridgePaletteSearchItemKind,
): PaletteSearchItemKind {
  if (kind === "task") return PaletteSearchItemKind.TASK;
  if (kind === "project") return PaletteSearchItemKind.PROJECT;
  if (kind === "document") return PaletteSearchItemKind.DOCUMENT;
  return PaletteSearchItemKind.EXPLAINER;
}

export function createWebSurfaceSenders(
  sendRaw: (init: WebToNativeInit) => void,
  isDisposed: () => boolean,
): DesktopBridgeWebSurfaceSenders {
  return {
    openLivePreview({ environmentId, botId, proofId, title, wake }) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: {
          case: "openLivePreview",
          value: { environmentId, botId, proofId, title, wake },
        },
      });
    },
    openTerminalPane(input: DesktopBridgeOpenTerminalPaneInput) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: {
          case: "openTerminalPane",
          value: {
            environmentId: input.environmentId ?? "",
            terminalId: input.terminalId,
            coreId: input.coreId ?? "",
            peek: input.peek === true,
          },
        },
      });
    },
    reportWebRoute(input: DesktopBridgeReportWebRouteInput) {
      if (isDisposed()) return;
      sendRaw({
        requestId: input.requestId ?? "",
        payload: {
          case: "reportWebRoute",
          value: {
            tabId: input.tabId,
            route: input.route,
            title: input.title,
            peek: input.peek === true,
          },
        },
      });
    },
    updatePreferences(input: {
      readonly theme?: DesktopBridgeTheme | undefined;
      readonly density?: DesktopBridgeDensity | undefined;
      readonly reducedMotion?: boolean | undefined;
    }) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: {
          case: "updatePreferences",
          value: {
            theme: toProtoTheme(input.theme),
            density: toProtoDensity(input.density),
            ...(input.reducedMotion !== undefined && { reducedMotion: input.reducedMotion }),
          },
        },
      });
    },
    updateShortcuts(preferencesJson: string) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: { case: "updateShortcuts", value: { preferencesJson } },
      });
    },
    notifyWebSurfaceReady(route: string, mountedTabs: number) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: { case: "webSurfaceReady", value: { route, mountedTabs } },
      });
    },
    reportExplainerSummary(input: DesktopBridgeExplainerSummaryInput) {
      if (isDisposed()) return;
      sendRaw({
        requestId: "",
        payload: {
          case: "reportExplainerSummary",
          value: {
            available: input.available,
            count: Math.max(0, Math.trunc(input.count)),
            hasUnread: input.available && input.hasUnread,
          },
        },
      });
    },
    respondPaletteSearch(input: DesktopBridgePaletteSearchResponseInput) {
      if (isDisposed()) return;
      sendRaw({
        requestId: input.requestId,
        payload: {
          case: "paletteSearchResponse",
          value: {
            query: input.query,
            items: input.items.map((item) => ({
              kind: toProtoPaletteSearchItemKind(item.kind),
              id: item.id,
              title: item.title,
              subtitle: item.subtitle ?? "",
              route: item.route,
              workspaceId: item.workspaceId ?? "",
              workspaceName: item.workspaceName ?? "",
              unread: item.unread === true,
            })),
          },
        },
      });
    },
  };
}

export async function dispatchOwnerAccessAction(
  request: (build: (requestId: string) => WebToNativeInit) => Promise<NativeToWeb>,
  environmentId: string,
  action: OwnerAccessActionInit,
): Promise<Uint8Array<ArrayBuffer>> {
  const reply = await request((requestId) => ({
    requestId,
    payload: {
      case: "ownerAccessAction",
      value: { environmentId, action },
    },
  }));
  if (reply.payload.case === "error") {
    throw new DesktopBridgeProtocolError(reply.payload.value.code, reply.payload.value.message);
  }
  if (reply.payload.case !== "ownerAccessAction") {
    throw new DesktopBridgeProtocolError(
      "unexpected_reply",
      "Unexpected reply for OwnerAccess action.",
    );
  }
  const response = reply.payload.value;
  if (response.outcome.case === "error") {
    throw new DesktopBridgeActionError(
      response.outcome.value.code,
      response.outcome.value.message,
      response.outcome.value.httpStatus,
    );
  }
  if (response.outcome.case !== "payloadJson") {
    throw new DesktopBridgeActionError(
      SensitiveActionErrorCode.SERVICE_ERROR,
      "Native host returned an empty OwnerAccess response.",
    );
  }
  const payload = new Uint8Array(response.outcome.value.byteLength);
  payload.set(response.outcome.value);
  return payload;
}
