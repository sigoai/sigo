import type { WebToNativeInit } from "./codec.ts";
import type { NativeToWeb } from "./gen/sigo/desktop_bridge/v1/desktop_bridge_pb.ts";
import { fromProtoDensity, fromProtoTheme, toProtoDensity, toProtoTheme } from "./preferences.ts";
import type {
  DesktopBridgeDensity,
  DesktopBridgeFocusEvent,
  DesktopBridgeNavigateEvent,
  DesktopBridgeOpenTerminalPaneInput,
  DesktopBridgePreferences,
  DesktopBridgeReportWebRouteInput,
  DesktopBridgeShortcutsSyncEvent,
  DesktopBridgeTheme,
} from "./types.ts";

export interface DesktopBridgeEventBus {
  dispatch(envelope: NativeToWeb): void;
  onNavigate(listener: (event: DesktopBridgeNavigateEvent) => void): () => void;
  onCloseTab(listener: (tabId: string) => void): () => void;
  onSyncPreferences(listener: (prefs: DesktopBridgePreferences) => void): () => void;
  onSyncShortcuts(listener: (event: DesktopBridgeShortcutsSyncEvent) => void): () => void;
  onFocusSurface(listener: (event: DesktopBridgeFocusEvent) => void): () => void;
  clear(): void;
}

export function createDesktopBridgeEventBus(): DesktopBridgeEventBus {
  const navigateListeners = new Set<(event: DesktopBridgeNavigateEvent) => void>();
  const closeTabListeners = new Set<(tabId: string) => void>();
  const preferencesListeners = new Set<(prefs: DesktopBridgePreferences) => void>();
  const shortcutsListeners = new Set<(event: DesktopBridgeShortcutsSyncEvent) => void>();
  const focusListeners = new Set<(event: DesktopBridgeFocusEvent) => void>();

  return {
    dispatch(envelope) {
      if (envelope.payload.case === "navigateWebSurface") {
        const nav = envelope.payload.value;
        const event: DesktopBridgeNavigateEvent = {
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
        };
        for (const listener of focusListeners) listener(event);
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
    clear() {
      navigateListeners.clear();
      closeTabListeners.clear();
      preferencesListeners.clear();
      shortcutsListeners.clear();
      focusListeners.clear();
    },
  };
}

export interface DesktopBridgeWebSurfaceSenders {
  openExternalUrl(url: string): void;
  openTerminalPane(input: DesktopBridgeOpenTerminalPaneInput): void;
  reportWebRoute(input: DesktopBridgeReportWebRouteInput): void;
  updatePreferences(input: {
    readonly theme?: DesktopBridgeTheme | undefined;
    readonly density?: DesktopBridgeDensity | undefined;
    readonly reducedMotion?: boolean | undefined;
  }): void;
  updateShortcuts(preferencesJson: string): void;
  notifyWebSurfaceReady(route: string, mountedTabs: number): void;
}

export function createWebSurfaceSenders(
  sendRaw: (init: WebToNativeInit) => void,
  isDisposed: () => boolean,
): DesktopBridgeWebSurfaceSenders {
  return {
    openExternalUrl(url: string) {
      if (isDisposed()) return;
      sendRaw({ requestId: "", payload: { case: "openExternalUrl", value: { url } } });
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
        requestId: "",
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
  };
}
