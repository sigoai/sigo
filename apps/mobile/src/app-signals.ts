import type { BotPushTarget, InboxTarget } from "@sigo/notifications/contract";
import type { InboxRequest } from "@sigo/terminals/contract";
import * as Network from "expo-network";
import {
  addNotificationResponseReceivedListener,
  clearLastNotificationResponse,
  DEFAULT_ACTION_IDENTIFIER,
  getLastNotificationResponse,
  type NotificationResponse,
} from "expo-notifications";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState, Keyboard } from "react-native";

import { flushPendingMarks, OPEN_QUICK_REPLY } from "./notification-actions.ts";
import { isBotQuestionAction, pushActionIntent } from "./push-actions.ts";
import { CONFIRM_ACTIONS_IN_APP, decodePush } from "./push-notifications.ts";

// System signals subscribed by the mobile shell: soft keyboard, foreground/background transitions, and notification taps.
// Each hook manages a single signal source and unsubscribes on unmount.

/** Whether the soft keyboard is visible. */
export function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", () => setVisible(true));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setVisible(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return visible;
}

/** Whether the app is in the foreground; `resume` increments on each return to foreground to reconnect terminals. */
export function useForeground(): { active: boolean; resume: number } {
  const [foreground, setForeground] = useState({
    active: AppState.currentState !== "background" && AppState.currentState !== "inactive",
    resume: 0,
  });
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      const active = state === "active";
      setForeground((current) =>
        current.active === active ? current : { active, resume: current.resume + Number(active) },
      );
    });
    return () => subscription.remove();
  }, []);
  return foreground;
}

/** Network recovery signal: increments `reconnectEpoch` when connectivity returns so projection streams and terminals resync immediately. */
export function useNetworkReconnect(): { online: boolean; reconnectEpoch: number } {
  const [state, setState] = useState({ online: true, reconnectEpoch: 0 });
  const wasOffline = useRef(false);

  useEffect(() => {
    let active = true;
    const apply = (next: {
      isConnected?: boolean | null;
      isInternetReachable?: boolean | null;
    }) => {
      if (!active) return;
      const online = next.isConnected !== false && next.isInternetReachable !== false;
      const recovered = online && wasOffline.current;
      wasOffline.current = !online;
      setState((current) => {
        if (current.online === online && !recovered) return current;
        return {
          online,
          reconnectEpoch: recovered ? current.reconnectEpoch + 1 : current.reconnectEpoch,
        };
      });
    };

    if (typeof Network.getNetworkStateAsync === "function") {
      void Network.getNetworkStateAsync()
        .then(apply)
        .catch(() => undefined);
    }
    const subscription =
      typeof Network.addNetworkStateListener === "function"
        ? Network.addNetworkStateListener(apply)
        : undefined;
    return () => {
      active = false;
      subscription?.remove();
    };
  }, []);

  return state;
}

export interface PushInbox {
  service: URL;
  environmentId: string;
  target?: InboxTarget;
  /** Opens the Quick reply view for this request (confirm keys, view expiration reason) instead of jumping straight to the terminal. */
  reply?: InboxRequest;
  /** Bot DecisionCard carried by a Bot push notification (opens full-screen Decision card or Bot conversation). */
  bot?: BotPushTarget;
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
export function usePushResponses(active: boolean, onOpen: (inbox: PushInbox) => void) {
  const [response, setResponse] = useState<NotificationResponse | undefined>(() => {
    const initial = getLastNotificationResponse();
    return initial && opensInApp(initial) ? initial : undefined;
  });
  const [failed, setFailed] = useState(false);
  const open = useEffectEvent(onOpen);

  useEffect(() => {
    let last: string | undefined;
    function queue(next: NotificationResponse) {
      const { identifier } = next.notification.request;
      if (!opensInApp(next) || last === identifier) return;
      last = identifier;
      setResponse(next);
    }
    const subscription = addNotificationResponseReceivedListener(queue);
    const initial = getLastNotificationResponse();
    if (initial) queue(initial);
    return () => subscription.remove();
  }, []);

  // Flush read/snooze marks that could not be sent while locked once back in the foreground.
  useEffect(() => {
    if (active) void flushPendingMarks().catch(() => undefined);
  }, [active]);

  useEffect(() => {
    if (!active || !response) return;
    let current = true;
    const { data } = response.notification.request.content;
    // Local action-result notifications or actions requiring in-app confirmation open the Quick reply view.
    const toQuickReply =
      response.actionIdentifier !== DEFAULT_ACTION_IDENTIFIER || data?.[OPEN_QUICK_REPLY] === true;
    void decodePush(data)
      .then(
        ({ request, bot, ...decoded }) => {
          if (!current) return;
          setFailed(false);
          if (bot) {
            open({ ...decoded, bot });
            return;
          }
          open(toQuickReply && request ? { ...decoded, reply: request } : decoded);
        },
        () => {
          if (current) setFailed(true);
        },
      )
      .finally(() => {
        if (!current) return;
        clearLastNotificationResponse();
        setResponse(undefined);
      });
    return () => {
      current = false;
    };
  }, [active, response]);

  /** User navigated elsewhere manually: discard any pending notification response and error state. */
  const dismiss = () => {
    setResponse(undefined);
    setFailed(false);
  };
  return { pending: response !== undefined, failed, dismiss };
}
