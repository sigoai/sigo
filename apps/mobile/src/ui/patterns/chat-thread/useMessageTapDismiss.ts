import { useRef } from "react";
import type { GestureResponderEvent, NativeTouchEvent } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";

const TAP_MAX_DISTANCE = 10;
const TAP_MAX_DURATION_MS = 300;

export function useMessageTapDismiss() {
  const tapStart = useRef<NativeTouchEvent | undefined>(undefined);

  function cancelTap() {
    tapStart.current = undefined;
  }

  function onTouchStart({ nativeEvent }: GestureResponderEvent) {
    tapStart.current =
      nativeEvent.touches.length === 1 && KeyboardController.isVisible() ? nativeEvent : undefined;
  }

  function onTouchMove({ nativeEvent }: GestureResponderEvent) {
    const start = tapStart.current;
    if (
      start &&
      Math.hypot(nativeEvent.pageX - start.pageX, nativeEvent.pageY - start.pageY) >
        TAP_MAX_DISTANCE
    ) {
      cancelTap();
    }
  }

  function onTouchEnd(event: GestureResponderEvent) {
    onTouchMove(event);
    const start = tapStart.current;
    cancelTap();
    if (start && event.nativeEvent.timestamp - start.timestamp <= TAP_MAX_DURATION_MS) {
      void KeyboardController.dismiss();
    }
  }

  return { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel: cancelTap };
}
