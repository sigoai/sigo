import {
  DesktopUpdatePhase,
  type NativeToWeb,
  type SyncDesktopUpdate,
} from "./gen/sigo/desktop_bridge/v1/desktop_bridge_pb.ts";
import { fromProtoDensity, fromProtoTheme } from "./preferences.ts";
import {
  type DesktopBridgeCarrierEvent,
  type DesktopBridgeFocusEvent,
  type DesktopBridgeFocusStateEvent,
  type DesktopBridgeNavigateEvent,
  type DesktopBridgePaletteSearchRequestEvent,
  type DesktopBridgePreferences,
  type DesktopBridgeShortcutsSyncEvent,
  type DesktopBridgeUpdate,
} from "./types.ts";

export interface DesktopBridgeEventBus {
  dispatch(envelope: NativeToWeb): void;
  onNavigate(listener: (event: DesktopBridgeNavigateEvent) => void): () => void;
  onCloseTab(listener: (tabId: string) => void): () => void;
  onToggleRightPanel(listener: (tabId: string) => void): () => void;
  onFindInView(listener: () => void): () => void;
  onDesktopUpdate(listener: (update: DesktopBridgeUpdate) => void): () => void;
  onConnectorSignInReturned(listener: (answer: string) => void): () => void;
  onSendKeptMessages(listener: () => void): () => void;
  onSyncPreferences(listener: (prefs: DesktopBridgePreferences) => void): () => void;
  onSyncShortcuts(listener: (event: DesktopBridgeShortcutsSyncEvent) => void): () => void;
  onFocusSurface(listener: (event: DesktopBridgeFocusEvent) => void): () => void;
  onFocusState(listener: (event: DesktopBridgeFocusStateEvent) => void): () => void;
  onCarrierEvent(listener: (event: DesktopBridgeCarrierEvent) => void): () => void;
  onPaletteSearchRequest(
    listener: (event: DesktopBridgePaletteSearchRequestEvent) => void,
  ): () => void;
  resetCarriers(reason: string): void;
  clear(): void;
}

function fromProtoUpdate({ phase, version, percent }: SyncDesktopUpdate): DesktopBridgeUpdate {
  switch (phase) {
    case DesktopUpdatePhase.CHECKING:
      return { phase: "checking" };
    case DesktopUpdatePhase.DOWNLOADING:
      return { phase: "downloading", version, percent };
    case DesktopUpdatePhase.PREPARING:
      return { phase: "preparing", version };
    case DesktopUpdatePhase.READY:
      return { phase: "ready", version };
    case DesktopUpdatePhase.RESTARTING:
      return { phase: "restarting", version };
    case DesktopUpdatePhase.FAILED:
      return { phase: "failed" };
    case DesktopUpdatePhase.UP_TO_DATE:
      return { phase: "up-to-date" };
    case DesktopUpdatePhase.OFF:
      return { phase: "off" };
    default:
      return { phase: "idle" };
  }
}

export function createDesktopBridgeEventBus(): DesktopBridgeEventBus {
  const navigateListeners = new Set<(event: DesktopBridgeNavigateEvent) => void>();
  const closeTabListeners = new Set<(tabId: string) => void>();
  const toggleRightPanelListeners = new Set<(tabId: string) => void>();
  const findInViewListeners = new Set<() => void>();
  const updateListeners = new Set<(update: DesktopBridgeUpdate) => void>();
  const signInReturnedListeners = new Set<(answer: string) => void>();
  const sendKeptListeners = new Set<() => void>();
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
      } else if (envelope.payload.case === "toggleRightPanel") {
        const tabId = envelope.payload.value.tabId;
        for (const listener of toggleRightPanelListeners) listener(tabId);
      } else if (envelope.payload.case === "findInView") {
        for (const listener of findInViewListeners) listener();
      } else if (envelope.payload.case === "syncDesktopUpdate") {
        const update = fromProtoUpdate(envelope.payload.value);
        for (const listener of updateListeners) listener(update);
      } else if (envelope.payload.case === "connectorSignInReturned") {
        const answer = envelope.payload.value.answer;
        for (const listener of signInReturnedListeners) listener(answer);
      } else if (envelope.payload.case === "sendKeptMessages") {
        for (const listener of sendKeptListeners) listener();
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
    onToggleRightPanel(listener) {
      toggleRightPanelListeners.add(listener);
      return () => {
        toggleRightPanelListeners.delete(listener);
      };
    },
    onFindInView(listener) {
      findInViewListeners.add(listener);
      return () => {
        findInViewListeners.delete(listener);
      };
    },
    onDesktopUpdate(listener) {
      updateListeners.add(listener);
      return () => {
        updateListeners.delete(listener);
      };
    },
    onSendKeptMessages(listener) {
      sendKeptListeners.add(listener);
      return () => {
        sendKeptListeners.delete(listener);
      };
    },
    onConnectorSignInReturned(listener) {
      signInReturnedListeners.add(listener);
      return () => {
        signInReturnedListeners.delete(listener);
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
    resetCarriers(reason) {
      for (const listener of carrierListeners) listener({ kind: "resetAll", reason });
    },
    clear() {
      navigateListeners.clear();
      closeTabListeners.clear();
      toggleRightPanelListeners.clear();
      findInViewListeners.clear();
      updateListeners.clear();
      signInReturnedListeners.clear();
      sendKeptListeners.clear();
      preferencesListeners.clear();
      shortcutsListeners.clear();
      focusListeners.clear();
      focusStateListeners.clear();
      carrierListeners.clear();
      paletteSearchListeners.clear();
    },
  };
}
