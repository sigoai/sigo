import type {
  BotPushTarget,
  InboxTarget,
  WorkspacePushPayload,
} from "@sigo/notifications/contract";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import type { InboxRequest } from "@sigo/terminals/contract";
import * as Network from "expo-network";
import {
  addNotificationResponseReceivedListener,
  clearLastNotificationResponse,
  DEFAULT_ACTION_IDENTIFIER,
  getLastNotificationResponse,
  type NotificationResponse,
} from "expo-notifications";
import { createContext, use, useEffect, useEffectEvent } from "react";
import { AppState, Keyboard } from "react-native";

import { probeMobileChannels, setMobileChannelForeground } from "./environment/relay.ts";
import { flushPendingMarks, OPEN_QUICK_REPLY } from "./notification-actions.ts";
import { isBotQuestionAction, pushActionIntent } from "./push-actions.ts";
import { CONFIRM_ACTIONS_IN_APP, decodePush, decodeWorkspacePush } from "./push-notifications.ts";

interface AppSignals {
  readonly keyboardVisible: boolean;
  readonly foreground: { readonly active: boolean; readonly resume: number };
  readonly network: { readonly online: boolean; readonly reconnectEpoch: number };
  readonly response: NotificationResponse | undefined;
  readonly failed: boolean;
}

export function createAppSignals() {
  const store = createStore<AppSignals>(() => ({
    keyboardVisible: false,
    foreground: {
      active: AppState.currentState !== "background" && AppState.currentState !== "inactive",
      resume: 0,
    },
    network: { online: true, reconnectEpoch: 0 },
    response: undefined,
    failed: false,
  }));

  function attach() {
    let current = true;
    let receivedNetworkEvent = false;
    let lastResponseId: string | undefined;
    function setKeyboard(keyboardVisible: boolean) {
      if (current && keyboardVisible !== store.getState().keyboardVisible)
        store.setState({ keyboardVisible });
    }
    function setForeground(active: boolean) {
      const { foreground } = store.getState();
      if (current && active !== foreground.active) {
        store.setState({ foreground: { active, resume: foreground.resume + Number(active) } });
        setMobileChannelForeground(active);
      }
    }
    function setNetwork(next: {
      isConnected?: boolean | null;
      isInternetReachable?: boolean | null;
    }) {
      if (!current) return;
      const online = next.isConnected !== false && next.isInternetReachable !== false;
      const { network } = store.getState();
      if (network.online !== online) {
        store.setState({
          network: { online, reconnectEpoch: network.reconnectEpoch + Number(online) },
        });
        if (online) probeMobileChannels();
      }
    }
    function queue(next: NotificationResponse) {
      if (!current || !opensInApp(next)) return;
      const { identifier } = next.notification.request;
      if (identifier === lastResponseId) return;
      lastResponseId = identifier;
      store.setState({ response: next });
    }
    const shown = Keyboard.addListener("keyboardDidShow", () => setKeyboard(true));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setKeyboard(false));
    const appState = AppState.addEventListener("change", (state) =>
      setForeground(state === "active"),
    );
    const network = Network.addNetworkStateListener?.((state) => {
      receivedNetworkEvent = true;
      setNetwork(state);
    });
    const push = addNotificationResponseReceivedListener(queue);
    const initial = getLastNotificationResponse();
    if (initial) queue(initial);
    setKeyboard(Keyboard.isVisible?.() ?? false);
    const appStateNow = AppState.currentState;
    if (appStateNow) {
      const active = appStateNow === "active";
      if (active === store.getState().foreground.active) setMobileChannelForeground(active);
      else setForeground(active);
    }
    void Network.getNetworkStateAsync?.()
      .then((state) => {
        if (!receivedNetworkEvent) setNetwork(state);
      })
      .catch(() => undefined);

    return () => {
      current = false;
      shown.remove();
      hidden.remove();
      appState.remove();
      network?.remove();
      push.remove();
    };
  }

  return { store, attach };
}

export const AppSignalsContext = createContext<ReturnType<typeof createAppSignals> | undefined>(
  undefined,
);

function useAppSignals() {
  const signals = use(AppSignalsContext);
  if (!signals) throw new Error("Mobile app signals are not mounted.");
  return signals.store;
}

export function useKeyboardVisible() {
  return useStore(useAppSignals(), ({ keyboardVisible }) => keyboardVisible);
}

export function useForeground() {
  return useStore(useAppSignals(), ({ foreground }) => foreground);
}

export function useNetworkReconnect() {
  return useStore(useAppSignals(), ({ network }) => network);
}

export interface PushInbox {
  service: URL;
  environmentId?: string;
  target?: InboxTarget;
  /** Opens the Quick reply view for this request (confirm keys, view expiration reason) instead of jumping straight to the terminal. */
  reply?: InboxRequest;
  /** Bot DecisionCard carried by a Bot push notification (opens full-screen Decision card or Bot conversation). */
  bot?: BotPushTarget;
  /** Account-level Workspace invitation or ownership transfer notification (ADR-0052, SIGO-593). */
  workspace?: WorkspacePushPayload;
}

/**
 * Whether this notification response should open the UI: tapping the notification itself, or action buttons/replies
 * that require in-app confirmation below Android 12. Other actions run in the background via `notification-actions`.
 */
function opensInApp({ actionIdentifier, userText }: NotificationResponse) {
  if (actionIdentifier === DEFAULT_ACTION_IDENTIFIER) return true;
  if (CONFIRM_ACTIONS_IN_APP && isBotQuestionAction(actionIdentifier)) return true;
  return CONFIRM_ACTIONS_IN_APP && pushActionIntent(actionIdentifier, userText).kind === "reply";
}

/**
 * Notification tap handling: captures OS-delivered responses (including cold launch), decrypts once foregrounded,
 * and passes to `onOpen` to open the pending item. `pending` is true while unhandled; `failed` indicates decryption failed.
 */
export function usePushResponses(
  active: boolean,
  onOpen: (inbox: PushInbox) => void | Promise<void>,
) {
  const store = useAppSignals();
  const response = useStore(store, (state) => state.response);
  const failed = useStore(store, (state) => state.failed);
  const open = useEffectEvent(onOpen);

  // Flush read/snooze marks that could not be sent while locked once back in the foreground.
  useEffect(() => {
    if (active) void flushPendingMarks().catch(() => undefined);
  }, [active]);

  useEffect(() => {
    if (!active || !response) return;
    let current = true;
    const stillCurrent = () => current && store.getState().response === response;
    const { data } = response.notification.request.content;
    const workspacePush = decodeWorkspacePush(data);
    if (workspacePush) {
      store.setState({ failed: false });
      void Promise.resolve(
        open({ service: workspacePush.service, workspace: workspacePush.payload }),
      )
        .catch(() => {
          if (stillCurrent()) store.setState({ failed: true });
        })
        .finally(() => {
          if (!stillCurrent()) return;
          clearLastNotificationResponse();
          store.setState({ response: undefined });
        });
      return () => {
        current = false;
      };
    }
    // Local action-result notifications or actions requiring in-app confirmation open the Quick reply view.
    const toQuickReply =
      response.actionIdentifier !== DEFAULT_ACTION_IDENTIFIER || data?.[OPEN_QUICK_REPLY] === true;
    void decodePush(data)
      .then(
        ({ request, bot, ...decoded }) => {
          if (!stillCurrent()) return;
          store.setState({ failed: false });
          if (bot) return open({ ...decoded, bot });
          return open(toQuickReply && request ? { ...decoded, reply: request } : decoded);
        },
        () => {
          if (stillCurrent()) store.setState({ failed: true });
        },
      )
      .finally(() => {
        if (!stillCurrent()) return;
        clearLastNotificationResponse();
        store.setState({ response: undefined });
      });
    return () => {
      current = false;
    };
  }, [active, response, store]);

  /** User navigated elsewhere manually: discard any pending notification response and error state. */
  const dismiss = () => {
    if (store.getState().response) clearLastNotificationResponse();
    store.setState({ response: undefined, failed: false });
  };
  return { pending: response !== undefined, failed, dismiss };
}
