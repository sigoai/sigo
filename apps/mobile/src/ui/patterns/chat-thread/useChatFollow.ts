import type { ChatRow } from "@sigo/daemon-protocol";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { Platform, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import {
  KeyboardController,
  type KeyboardChatScrollViewRef,
} from "react-native-keyboard-controller";

import { useMessageTapDismiss } from "./useMessageTapDismiss.ts";

/** Distance from an edge that still counts as being at it. */
const EDGE = 48;
/** A drag this far toward earlier messages puts the keyboard away. */
const DISMISS_DRAG = 16;
/** The list shows even if it has not landed at the end by then. */
const LANDING_FALLBACK_MS = 1000;

/** The conversation's place: at its end it follows what arrives, and a reader further up stays where they read. */
export function useChatFollow({
  rows,
  shown,
  onNearStart,
}: {
  readonly rows: readonly ChatRow[];
  readonly shown: boolean;
  readonly onNearStart: () => void;
}) {
  const scroll = useRef<KeyboardChatScrollViewRef>(null);
  const messageTap = useMessageTapDismiss();
  const [sendingWithKeyboard, setSendingWithKeyboard] = useState(false);
  const [landed, setLanded] = useState(false);
  /** Following the latest row: true until the reader scrolls up, and again once they are back at the end. */
  const [following, setFollowing] = useState(true);
  /** The last row there was when the reader left the end. */
  const [seen, setSeen] = useState<string>();
  /** Where the current drag started, while the finger is down. */
  const dragStart = useRef<number | undefined>(undefined);
  /**
   * The first landing at the end waits for the room under the card: the list applies it as a content inset a frame
   * after the first content arrives, and a scroll to the end before that stops short of it. Later changes to that
   * room keep the end in view by themselves (`keyboardLiftBehavior`).
   */
  const landing = useRef(true);
  const contentHeight = useRef(0);

  // A list with nothing to land on (or a slow inset) shows anyway after a moment.
  useEffect(() => {
    if (!shown || landed) return undefined;
    const timer = setTimeout(() => setLanded(true), LANDING_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [shown, landed]);

  function onScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    const atEnd = contentOffset.y + layoutMeasurement.height >= contentSize.height - EDGE;
    if (following && !atEnd) setSeen(rows.at(-1)?.id);
    setFollowing(atEnd);
    if (contentOffset.y < EDGE) onNearStart();
    const start = dragStart.current;
    if (
      start !== undefined &&
      contentOffset.y < start - DISMISS_DRAG &&
      KeyboardController.isVisible()
    ) {
      dragStart.current = undefined;
      void KeyboardController.dismiss();
    }
  }

  const toEnd = (animated: boolean) => scroll.current?.scrollToEnd({ animated });
  const arrived = following ? [] : rows.slice(rows.findIndex(({ id }) => id === seen) + 1);

  return {
    /** Whether the way back to the end shows, and how many messages came since the reader left it. */
    away: shown && landed && !following && rows.length > 0,
    unread: arrived.filter(({ kind }) => kind.case === "you" || kind.case === "reply").length,
    jump: () => {
      void Haptics.selectionAsync().catch(() => undefined);
      setFollowing(true);
      toEnd(true);
    },
    /** Sent, the keyboard goes, so the reply has the screen, and the list ends at the latest row. */
    afterSend: () => {
      void Haptics.selectionAsync().catch(() => undefined);
      setFollowing(true);
      // On iOS the list stays lifted while the keyboard goes.
      if (Platform.OS === "ios" && KeyboardController.isVisible()) setSendingWithKeyboard(true);
      // A frame for the cleared draft to land before the keyboard chooses where the list rests.
      requestAnimationFrame(() => {
        void KeyboardController.dismiss().finally(() => {
          setSendingWithKeyboard(false);
          toEnd(true);
        });
      });
    },
    messageTap,
    list: {
      ref: scroll,
      // Hidden until it has landed at the end, so the first frames do not show it scrolling there.
      style: { opacity: landed ? 1 : 0 },
      // The list lifts with the keyboard only while the reader is at the end, as the card rises. Sent with the
      // keyboard up, the list stays lifted as the keyboard goes, and then scrolls to the end itself.
      keyboardLiftBehavior: sendingWithKeyboard ? "persistent" : "whenAtEnd",
      // Earlier rows arrive above what the reader is looking at; keep it in place. Only while they read there: at the
      // end it would hold the first message still and push a new one under the card.
      maintainVisibleContentPosition: following ? undefined : { minIndexForVisible: 0 },
      onScroll,
      onScrollBeginDrag({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
        messageTap.onTouchCancel();
        dragStart.current = nativeEvent.contentOffset.y;
      },
      onScrollEndDrag() {
        dragStart.current = undefined;
      },
      onContentSizeChange(_width: number, height: number) {
        contentHeight.current = height;
        // On the next frame, once the room under the card has caught up with the new content.
        if (following) requestAnimationFrame(() => toEnd(false));
      },
      onContentInsetChange() {
        if (contentHeight.current === 0) return;
        const first = landing.current;
        if (!first && (!following || KeyboardController.isVisible())) return;
        landing.current = false;
        // The native inset reaches the scroll view on the next frame. With the keyboard down, follow later changes of
        // the card too, such as a question.
        requestAnimationFrame(() => {
          if (following) toEnd(false);
          if (first) setLanded(true);
        });
      },
    },
  } as const;
}
